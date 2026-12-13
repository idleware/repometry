// A new worker pays a cold first commit, so it starts only with a share of at least this many commits.
export const minimumShare = 25;
// The part of the largest peak kept free: a new worker must leave it, and a worker stops early once it is used up.
const spare = 1 / 4;

/**
 * Resident memory of a range worker in bytes: the most it held up to its latest commit and what it held after it; both are
 * zero before its first commit.
 */
interface Footprint {
  readonly peak: number;
  readonly current: number;
}

/** Memory left once every running worker grows to the largest peak any of them reached after a commit. */
function headroom(footprints: readonly Footprint[], available: number): number {
  const peak = largestPeak(footprints);
  return available - footprints.reduce((sum, footprint) => sum + Math.max(0, peak - footprint.current), 0);
}

/**
 * Another worker fits when the headroom holds the largest measured peak plus the spare part of it. Nothing fits before a
 * worker has finished a commit.
 */
export function fitsAnotherWorker(footprints: readonly Footprint[], available: number): boolean {
  const peak = largestPeak(footprints);
  return peak > 0 && headroom(footprints, available) >= peak * (1 + spare);
}

function largestPeak(footprints: readonly Footprint[]): number {
  return Math.max(0, ...footprints.map(footprint => footprint.peak));
}

interface Share {
  next: number;
  end: number;
}

/**
 * Hands out the commits of a range to workers in contiguous shares, so each worker reuses its history cache. The first
 * worker owns the whole range. A later worker takes the later half of the largest share, and a worker whose share runs out
 * takes over the later half of another one. Commits are indices into the range.
 */
export class RangePlan {
  readonly #shares = new Map<number, Share>();
  readonly #footprints = new Map<number, Footprint>();
  readonly #current = new Map<number, number>();
  #orphans: Share[] = [];
  #workers = 0;
  #failed = false;
  /** Whether the latest admission was refused only because another worker would not fit in memory. */
  memoryBound = false;

  constructor(length: number, readonly limit: number) {
    if (length > 0) this.#orphans.push({ next: 0, end: length });
  }

  /** Worker processes alive, including those finishing after their share was given away. */
  get running(): number {
    return this.#footprints.size;
  }

  /** The largest peak any running worker has reported, in bytes. */
  get peak(): number {
    return largestPeak([...this.#footprints.values()]);
  }

  /** Starts the first worker unconditionally, and each later one only while it fits in the available memory. */
  admit(available: number): number | undefined {
    this.memoryBound = false;
    if (this.#failed || this.running >= this.limit) return undefined;
    const first = this.running === 0;
    if (!first && (this.peak === 0 || !this.#shareable(minimumShare))) return undefined;
    if (!first && !fitsAnotherWorker([...this.#footprints.values()], available)) {
      this.memoryBound = true;
      return undefined;
    }
    const share = this.#take(first ? 1 : minimumShare);
    if (share === undefined) return undefined;
    const worker = this.#workers++;
    this.#shares.set(worker, share);
    this.#footprints.set(worker, { peak: 0, current: 0 });
    return worker;
  }

  /**
   * Records a worker's footprint after a commit. Returns false when the worker should stop because the available memory
   * fell below the spare part of the largest peak; the last worker with a share always continues.
   */
  report(worker: number, footprint: Footprint, available: number): boolean {
    this.#current.delete(worker);
    this.#footprints.set(worker, footprint);
    if (this.#shares.size < 2 || !this.#shares.has(worker) || available >= this.peak * spare) return true;
    this.#release(worker);
    return false;
  }

  /** The next commit for a worker, from its own share or taken over from another; undefined when nothing is left. */
  next(worker: number): number | undefined {
    this.#current.delete(worker);
    let share = this.#shares.get(worker);
    if (share === undefined) return undefined;
    if (share.next === share.end) {
      share = this.#take(1);
      if (share === undefined) return undefined;
      this.#shares.set(worker, share);
    }
    this.#current.set(worker, share.next);
    return share.next++;
  }

  /**
   * Removes a worker that exited. Returns the commit it did not report and, when no worker with a share is left, the commits
   * nobody will inspect. A worker that exits without reporting its commit or with an error stops further admissions.
   */
  exit(worker: number, clean: boolean): { readonly lost?: number; readonly abandoned: readonly number[] } {
    const lost = this.#current.get(worker);
    this.#current.delete(worker);
    this.#footprints.delete(worker);
    this.#release(worker);
    if (!clean || lost !== undefined) this.#failed = true;
    if (this.#shares.size > 0) return { lost, abandoned: [] };
    const abandoned = this.#orphans.flatMap(({ next, end }) => Array.from({ length: end - next }, (_, index) => next + index));
    this.#orphans = [];
    return { lost, abandoned };
  }

  #release(worker: number): void {
    const share = this.#shares.get(worker);
    this.#shares.delete(worker);
    if (share !== undefined && share.next < share.end) this.#orphans.push(share);
  }

  #shareable(minimum: number): boolean {
    return this.#orphans.some(share => share.end - share.next >= minimum) || Math.ceil(this.#largest() / 2) >= minimum;
  }

  #largest(): number {
    return Math.max(0, ...[...this.#shares.values()].map(share => share.end - share.next));
  }

  /** Takes the earliest share nobody owns, or else the later half of the largest owned share. */
  #take(minimum: number): Share | undefined {
    const orphan = this.#orphans.findIndex(share => share.end - share.next >= minimum);
    if (orphan >= 0) return this.#orphans.splice(orphan, 1)[0];
    const remaining = this.#largest();
    const largest = [...this.#shares.values()].find(share => share.end - share.next === remaining);
    const size = Math.ceil(remaining / 2);
    if (largest === undefined || size === 0 || size < minimum) return undefined;
    largest.end -= size;
    return { next: largest.end, end: largest.end + size };
  }
}
