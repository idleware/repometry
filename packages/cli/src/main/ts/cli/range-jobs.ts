import { isRecord } from '@repometry/core/internal/model/plugin-data.js';
import { diagnosticLine } from '@repometry/core/internal/model/diagnostic-text.js';
import { fork } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { lstat, realpath } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { analysisProfile } from '@repometry/core/internal/usecases/analysis/analysis-report.js';
import { LocalReportStore } from '@repometry/report/internal/json/store/local-store.js';
import type { CommandProgress } from '@repometry/core/internal/model/progress.js';
import type { Distribution } from '../compose/distribution.js';
import { profileForConfiguredPlugins } from '../compose/inspect.js';
import { fileThreads, inspectCommits, rangeInspector } from './range-inspection.js';
import type { CommitOutcome, RangeConfiguration, RangeInspection, RangeMessage, RangeReply } from './range-inspection.js';
import type { loadConfig } from './config.js';

// A new worker pays a cold first commit, so it starts only with a share of at least this many commits.
const minimumShare = 25;
// The part of the largest peak kept free: a new worker must leave it, and a worker stops early once it is used up.
const spare = 1 / 4;
type Outcome = CommitOutcome | { readonly commit: string; readonly state: 'skipped' };

/**
 * Resident memory of a range worker in bytes: the most it held up to its latest commit and what it held after it; both are
 * zero before its first commit.
 */
export interface Footprint {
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

interface RangeOptions {
  readonly inspection: RangeInspection;
  readonly config: Awaited<ReturnType<typeof loadConfig>>;
  readonly configuration: RangeConfiguration;
  readonly concurrency?: number;
  readonly skipSaved: boolean;
  /** The distribution the configuration loads, which file threads load again. */
  readonly distribution?: Distribution;
  /** Adds up the phase times of the commits, which the workers measure. */
  readonly progress?: CommandProgress;
}

export async function analyzeCommits(commits: readonly string[], options: RangeOptions) {
  const { inspection, config, configuration, concurrency, skipSaved, distribution, progress } = options;
  const outcomes = new Map<string, Outcome>();
  const control = new AbortController();
  const { signal } = control;
  const stop = () => {
    if (signal.aborted) return;
    control.abort();
    process.stderr.write('Stopping after the current commit in each worker.\n');
  };
  process.on('SIGINT', stop);
  const width = String(commits.length).length;
  const record = (outcome: Outcome) => {
    outcomes.set(outcome.commit, outcome);
    if ('times' in outcome) progress?.add(outcome.times);
    const state = outcome.state === 'failed' ? `failed: ${diagnosticLine(outcome.error)}` : outcome.state;
    process.stderr.write(`[${String(outcomes.size).padStart(width)}/${commits.length}] ${outcome.commit.slice(0, 7)} ${state}\n`);
  };
  try {
    const pending = await pendingCommits(commits, inspection.output, skipSaved, config.plugins.map(({ id }) => id), signal, record);
    const cores = availableParallelism();
    const limit = Math.min(concurrency ?? cores, cores);
    // A second worker needs a share of its own from what remains after the first commit.
    if (!signal.aborted && (limit === 1 || Math.ceil((pending.length - 1) / 2) < minimumShare)) {
      // One process inspects the range, so its commits may use every core.
      const inspectCommit = rangeInspector(inspection, config, () => fileThreads(configuration, cores, distribution));
      await inspectCommits(pending, inspectCommit, () => signal.aborted, record);
    } else if (!signal.aborted) {
      await runWorkers(pending, new RangePlan(pending.length, limit), inspection, configuration, signal, record, cores);
    }
    const results = collectOutcomes(commits, outcomes);
    if (results.analyzed.length || results.skipped.length) {
      await new LocalReportStore(await realpath(inspection.output)).refreshSummary();
    }
    const latest = outcomes.get(results.analyzed.at(-1) ?? '');
    const missingLanguagePlugins = latest && 'missingLanguagePlugins' in latest ? latest.missingLanguagePlugins : [];
    return { ...results, interrupted: signal.aborted, missingLanguagePlugins };
  } finally {
    process.removeListener('SIGINT', stop);
  }
}

async function pendingCommits(commits: readonly string[], store: string, skipSaved: boolean, configured: readonly string[],
  signal: AbortSignal, record: (outcome: Outcome) => void): Promise<readonly string[]> {
  if (!skipSaved) return commits;
  const pending: string[] = [];
  for (const commit of commits) {
    if (signal.aborted) break;
    if (await isSaved(store, commit, configured)) record({ commit, state: 'skipped' });
    else pending.push(commit);
  }
  return pending;
}

/**
 * Keep inspections with imports, which an automatic refresh cannot reproduce, and inspections from the current profile made
 * with every plugin the config lists now: turning a plugin on reaches the commits saved without it.
 */
export async function isSaved(store: string, id: string, configured: readonly string[] = []): Promise<boolean> {
  try {
    if (!(await lstat(join(store, 'commits', id, 'report.json'))).isFile()) return false;
    const config = await new LocalReportStore(store).savedAppliedConfig(id);
    if (config === undefined) return false;
    if (isRecord(config.coverage) || [config.findingImports, config.licenseImports].some(inputs => Array.isArray(inputs) && inputs.length > 0)) {
      return true;
    }
    const saved = new Set(Array.isArray(config.configuredPlugins) ? config.configuredPlugins : []);
    const profile = profileForConfiguredPlugins(configured);
    const matches = config.profile === profile || (profile === analysisProfile && config.profile === profileForConfiguredPlugins([...saved]));
    return matches && configured.every(plugin => saved.has(plugin));
  } catch (error) {
    if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return false;
    throw error;
  }
}

function collectOutcomes(commits: readonly string[], outcomes: ReadonlyMap<string, Outcome>) {
  const analyzed: string[] = [], partial: string[] = [], skipped: string[] = [];
  const failed: { commit: string; error: string }[] = [];
  for (const commit of commits) {
    const outcome = outcomes.get(commit);
    switch (outcome?.state) {
      case 'partial': partial.push(commit);
      // Partial analysis still leaves a saved report.
      case 'analyzed': analyzed.push(commit); break;
      case 'skipped': skipped.push(commit); break;
      case 'failed': failed.push({ commit, error: outcome.error }); break;
    }
  }
  return { analyzed, partial, skipped, failed };
}

const gib = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GiB`;

/**
 * Runs one worker process per admitted share. Each reply carries the worker's memory; the plan then hands the worker its
 * next commit, may stop it to leave memory for the others, and admits more workers while they fit.
 */
function runWorkers(commits: readonly string[], plan: RangePlan, inspection: RangeInspection, configuration: RangeConfiguration,
  signal: AbortSignal, record: (outcome: CommitOutcome) => void, cores: number): Promise<void> {
  const live = new Set<ChildProcess>();
  const threads = new ThreadShares(cores);
  let noted = false;
  return new Promise(resolve => {
    const interrupt = () => {
      for (const child of live) send(child, { kind: 'stop' });
    };
    signal.addEventListener('abort', interrupt, { once: true });

    const admit = () => {
      if (signal.aborted) return;
      let available = process.availableMemory();
      for (let worker = plan.admit(available); worker !== undefined; worker = plan.admit(available = process.availableMemory())) {
        launch(worker);
      }
      if (plan.memoryBound && !noted) {
        noted = true;
        process.stderr.write(`Memory holds ${plan.running} range workers: each needs up to ${gib(plan.peak)}, `
          + `and ${gib(available)} is available.\n`);
      }
    };

    const launch = (worker: number) => {
      // A terminal interrupt reaches the coordinator. Workers finish their current Git and analyzer subprocesses.
      const child = fork(new URL('./range-worker.js', import.meta.url), [], {
        detached: process.platform !== 'win32', execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      });
      live.add(child);
      let last: { readonly peak: number; readonly available: number } | undefined;
      let finished = false;
      const finish = (error: string | undefined) => {
        if (finished) return;
        finished = true;
        live.delete(child);
        threads.release(worker);
        const { lost, abandoned } = plan.exit(worker, error === undefined);
        if (!signal.aborted) {
          const reason = error ?? 'Range worker exited before reporting its commit';
          for (const index of lost === undefined ? abandoned : [lost, ...abandoned]) {
            record({ commit: commits[index]!, state: 'failed', error: reason });
          }
        }
        if (live.size === 0) {
          signal.removeEventListener('abort', interrupt);
          resolve();
        }
      };
      child.on('message', ({ outcome, peak, current }: RangeReply) => {
        threads.release(worker);
        record(outcome);
        if (signal.aborted) return send(child, { kind: 'done' });
        const available = process.availableMemory();
        last = { peak, available };
        if (!plan.report(worker, { peak, current }, available)) {
          process.stderr.write(`A range worker stops early: ${gib(available)} is available and each worker needs up to ${gib(plan.peak)}.\n`);
          return send(child, { kind: 'done' });
        }
        // New workers split the remaining shares before this one takes its next commit.
        admit();
        const next = plan.next(worker);
        send(child, next === undefined ? { kind: 'done' }
          : { kind: 'commit', commit: commits[next]!, threads: threads.take(worker, plan.running) });
      });
      child.once('error', error => finish(error.message));
      child.once('close', (code, cause) => finish(code === 0 ? undefined : `Range worker exited with ${cause ?? code}`
        + (cause !== null && last !== undefined ? ` after its memory peaked at ${gib(last.peak)} with ${gib(last.available)} available` : '')));
      const first = plan.next(worker)!;
      const message: RangeMessage = { kind: 'start', commit: commits[first]!, threads: threads.take(worker, plan.running), inspection,
        configuration };
      send(child, message);
      if (signal.aborted) send(child, { kind: 'stop' });
    };

    admit();
  });
}

/**
 * The file threads of the commits the workers are inspecting, which never add up to more than the cores. A commit gets an
 * equal part of the cores for the running workers, at most what the other workers' commits leave, and at least one.
 */
export class ThreadShares {
  readonly #taken = new Map<number, number>();

  constructor(readonly cores: number) {}

  take(worker: number, running: number): number {
    const others = [...this.#taken].reduce((sum, [owner, count]) => owner === worker ? sum : sum + count, 0);
    const count = Math.max(1, Math.min(Math.floor(this.cores / Math.max(1, running)), this.cores - others));
    this.#taken.set(worker, count);
    return count;
  }

  /** The worker finished its commit or exited. */
  release(worker: number): void {
    this.#taken.delete(worker);
  }
}

function send(child: ChildProcess, message: RangeMessage): void {
  // A worker that is gone reports through its close event.
  if (child.connected) child.send(message, () => {});
}
