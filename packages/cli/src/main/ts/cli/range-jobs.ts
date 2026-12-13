import { diagnosticLine } from '@repometry/core/internal/model/diagnostic-text.js';
import { fork } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { LocalReportStore } from '@repometry/report/internal/store.js';
import type { CommandProgress } from '@repometry/core/internal/model/progress.js';
import type { Distribution } from '../compose/distribution.js';
import { prefetchCommits } from '../api/git/remote-repository.js';
import { fileThreads, inspectCommits, rangeInspector } from './range-inspection.js';
import type { CommitOutcome, RangeConfiguration, RangeInspection, RangeMessage, RangeReply } from './range-inspection.js';
import type { loadConfig } from './config.js';
import { inspectionKey } from '../compose/inspection-key.js';
import { savedCommitConfig } from './range-inspection.js';

import { minimumShare, RangePlan } from './range-plan.js';

export { fitsAnotherWorker, RangePlan } from './range-plan.js';

type Outcome = CommitOutcome | { readonly commit: string; readonly state: 'skipped' };

interface RangeOptions {
  readonly inspection: RangeInspection;
  readonly config: Awaited<ReturnType<typeof loadConfig>>;
  readonly configuration: RangeConfiguration;
  readonly concurrency?: number;
  readonly skipSaved?: boolean;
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
    const pending = skipSaved ? await pendingCommits(commits, inspection, signal, record) : commits;
    if (!signal.aborted) await prefetchCommits(inspection.directory, pending);
    const cores = availableParallelism();
    const limit = Math.min(concurrency ?? cores, cores);
    // A second worker needs a share of its own from what remains after the first commit.
    if (!signal.aborted && (limit === 1 || Math.ceil((pending.length - 1) / 2) < minimumShare)) {
      // One process inspects the range, so its commits may use every core.
      const inspectCommit = rangeInspector(inspection, config, () => fileThreads(configuration, cores, distribution));
      await inspectCommits(pending, inspectCommit, () => signal.aborted, record);
    } else if (!signal.aborted) {
      await runWorkers(pending, { plan: new RangePlan(pending.length, limit), inspection, configuration, signal, record, cores });
    }
    const results = collectOutcomes(commits, outcomes);
    if (results.analyzed.length || results.skipped.length) {
      await new LocalReportStore(await realpath(inspection.output)).refreshSummary();
    }
    const latest = outcomes.get(results.analyzed.at(-1) ?? '');
    const missingLanguagePlugins = latest && 'missingLanguagePlugins' in latest ? latest.missingLanguagePlugins : [];
    const diagnostics = results.partial.flatMap(commit => {
      const outcome = outcomes.get(commit);
      return outcome?.state === 'partial' ? outcome.diagnostics ?? [] : [];
    });
    return { ...results, interrupted: signal.aborted, missingLanguagePlugins, diagnostics };
  } finally {
    process.removeListener('SIGINT', stop);
  }
}

async function pendingCommits(commits: readonly string[], inspection: RangeInspection, signal: AbortSignal,
  record: (outcome: Outcome) => void): Promise<readonly string[]> {
  const store = new LocalReportStore(inspection.output);
  const pending: string[] = [];
  for (const commit of commits) {
    if (signal.aborted) break;
    const saved = await savedCommitConfig(store, commit, false);
    const imports = typeof saved?.importKey === 'string' ? saved.importKey : undefined;
    if (saved?.inspectionKey === inspectionKey(inspection.profileKey, imports)) record({ commit, state: 'skipped' });
    else pending.push(commit);
  }
  return pending;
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
function runWorkers(commits: readonly string[], { plan, inspection, configuration, signal, record, cores }: {
  readonly plan: RangePlan;
  readonly inspection: RangeInspection;
  readonly configuration: RangeConfiguration;
  readonly signal: AbortSignal;
  readonly record: (outcome: CommitOutcome) => void;
  readonly cores: number;
}): Promise<void> {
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
