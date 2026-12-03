/**
 * What a long run says while it works, so a big repository never looks hung: the phase that is taking a while, and for a
 * long loop a count at most once per interval. A quick phase says nothing. Lines only, never in-place updates, so CI logs
 * stay readable. Every line starts with the time since the command started, and a slow command ends with a digest of the
 * time each named phase took.
 */
export interface Progress {
  /** Starts a phase. Its optional short `name` (for example "inspecting") puts the time it took into the digest. */
  phase(text: string, name?: string): void;
  step(done: number, total: number, unit: string): void;
}

/** Milliseconds per phase name, in the order the phases first ran. */
export type PhaseTimes = Readonly<Record<string, number>>;

export interface DigestOptions {
  readonly failed?: boolean;
  /** Commits inspected by a range, for the wall time and the pace. */
  readonly commits?: number;
  /** The times were summed over parallel workers, so they can exceed the wall time. */
  readonly summed?: boolean;
}

export interface CommandProgress extends Progress {
  /** Adds phase times measured elsewhere, such as by range workers. */
  add(times: PhaseTimes): void;
  /** Says how long the command took and where, unless it was quicker than the delay or never used progress. */
  digest(options?: DigestOptions): void;
}

export const silentProgress: Progress = { phase() {}, step() {} };

/** Measures the named phases and says nothing. */
export function phaseTimer(): Progress & { add(times: PhaseTimes): void; times(): PhaseTimes } {
  const totals = new Map<string, number>();
  let active: { readonly name: string; readonly since: number } | undefined;
  const close = () => {
    if (active !== undefined) totals.set(active.name, (totals.get(active.name) ?? 0) + Date.now() - active.since);
    active = undefined;
  };
  return {
    phase(_text, name) {
      close();
      if (name !== undefined) active = { name, since: Date.now() };
    },
    step() {},
    add(times) {
      for (const [name, milliseconds] of Object.entries(times)) totals.set(name, (totals.get(name) ?? 0) + milliseconds);
    },
    times() {
      close();
      return Object.fromEntries(totals);
    },
  };
}

/** A phase is shown once it has run for `delay` milliseconds; counts follow every `interval` milliseconds after that. */
export function lineProgress(write: (line: string) => void, { delay = 3000, interval = 5000 } = {}): CommandProgress {
  const started = Date.now();
  const timer = phaseTimer();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let current = '';
  let shown = true;
  let used = false;
  let last = started;
  const say = (text: string) => write(`[${clock(Date.now() - started)}] ${text}`);
  const show = () => {
    if (shown) return;
    shown = true;
    say(current);
  };
  return {
    phase(text, name) {
      used = true;
      timer.phase(text, name);
      if (timeout !== undefined) clearTimeout(timeout);
      current = text;
      shown = false;
      last = Date.now();
      timeout = setTimeout(show, delay);
      (timeout as { unref?: () => void }).unref?.();
    },
    step(done, total, unit) {
      if (Date.now() - last < interval || done >= total) return;
      show();
      last = Date.now();
      say(`${count(done)} of ${count(total)} ${unit}.`);
    },
    add(times) {
      used = true;
      timer.add(times);
    },
    digest({ failed = false, commits = 0, summed = false } = {}) {
      if (timeout !== undefined) clearTimeout(timeout);
      const elapsed = Date.now() - started;
      const steps = Object.entries(timer.times()).map(([name, milliseconds]) => `${name} ${duration(milliseconds)}`);
      if (elapsed < delay || (!used && commits === 0)) return;
      const pace = commits > 0 ? `, ${count(commits)} ${commits === 1 ? 'commit' : 'commits'}, ${count(Math.round(commits * 60_000 / elapsed))} per minute` : '';
      const list = steps.length === 0 ? '' : summed ? ` Across workers: ${steps.join(', ')}.`
        : ` ${steps.join(', ').replace(/^./, letter => letter.toUpperCase())}.`;
      write(`${failed ? 'Failed after' : 'Done in'} ${clock(elapsed)}${pace}.${list}`);
    },
  };
}

/** Runs a command and says its digest when it ends, whether it succeeded or failed. */
export async function timed<T>(progress: CommandProgress, run: () => Promise<T>, options?: (result: T) => DigestOptions): Promise<T> {
  let result: T;
  try {
    result = await run();
  } catch (error) {
    progress.digest({ failed: true });
    throw error;
  }
  progress.digest(options?.(result));
  return result;
}

/** `m:ss`, or `h:mm:ss` past an hour. */
export function clock(milliseconds: number): string {
  const seconds = Math.floor(milliseconds / 1000);
  const rest = String(seconds % 60).padStart(2, '0');
  return seconds >= 3600 ? `${Math.floor(seconds / 3600)}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:${rest}`
    : `${Math.floor(seconds / 60)}:${rest}`;
}

/** `N.N s` under a minute, `m:ss` beyond. */
export function duration(milliseconds: number): string {
  return milliseconds < 59_950 ? `${(milliseconds / 1000).toFixed(1)} s` : clock(milliseconds);
}

export function count(value: number): string {
  return value.toLocaleString('en-US');
}
