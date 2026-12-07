import { phaseTimer } from '@repometry/core/internal/model/progress.js';
import type { PhaseTimes } from '@repometry/core/internal/model/progress.js';
import { LocalReportStore, rangeSaveSession } from '@repometry/report/internal/json/store/local-store.js';
import type { Distribution } from '../compose/distribution.js';
import type { FileThreads } from '../compose/file-threads.js';
import { HistoryCache } from '../compose/history-cache.js';
import { inspectWithOptions } from '../compose/inspect.js';
import { inspectionKey } from '../compose/inspection-key.js';
import { savedImports } from '../compose/saved-imports.js';
import { detectMissingLanguages } from '../compose/language-discovery.js';
import type { MissingLanguagePlugin } from '../compose/language-discovery.js';
import type { Report } from '@repometry/core/internal/model/report.js';
import type { loadConfig } from './config.js';

export interface RangeInspection {
  readonly directory: string;
  readonly output: string;
  readonly exclude: readonly string[];
  readonly profileKey: string;
}

export type CommitOutcome =
  | { readonly commit: string; readonly state: 'analyzed' | 'partial'; readonly missingLanguagePlugins: readonly MissingLanguagePlugin[];
    /** Milliseconds this commit spent in each named phase. */
    readonly times: PhaseTimes;
    /** Why a partial commit is partial. */
    readonly diagnostics?: Report['diagnostics'] }
  | { readonly commit: string; readonly state: 'failed'; readonly error: string };

export interface RangeConfiguration {
  readonly value: unknown;
  readonly root: string;
  readonly file: string | undefined;
  readonly distributionModule?: string;
  readonly remote?: boolean;
  readonly untrusted?: boolean;
}

/**
 * Messages to a range worker: the first commit with the setup, each next commit, the end of its work, or an interrupt. A commit
 * comes with the most file threads it may use.
 */
export type RangeMessage =
  | { readonly kind: 'start'; readonly commit: string; readonly threads: number; readonly inspection: RangeInspection;
    readonly configuration: RangeConfiguration }
  | { readonly kind: 'commit'; readonly commit: string; readonly threads: number }
  | { readonly kind: 'done' }
  | { readonly kind: 'stop' };

/** A range worker's reply after each commit, with its peak and current resident memory in bytes. */
export interface RangeReply {
  readonly outcome: CommitOutcome;
  readonly peak: number;
  readonly current: number;
}

/**
 * Threads that inspect a commit's files, at most `count`. Each loads the plugins from the configuration, as a range worker
 * does, so a distribution must name its module.
 */
export function fileThreads(configuration: RangeConfiguration, count: number, distribution?: Distribution): FileThreads | undefined {
  if (count < 2 || (distribution !== undefined && distribution.moduleUrl === undefined)) return undefined;
  return { count, script: new URL('./file-thread.js', import.meta.url), data: configuration };
}

export function rangeInspector(inspection: RangeInspection, config: Awaited<ReturnType<typeof loadConfig>>,
  threads: () => FileThreads | undefined = () => undefined) {
  const { plugins, ...profile } = config;
  const history = new HistoryCache(profile);
  const save = rangeSaveSession();
  const { directory, output, exclude, profileKey } = inspection;
  const store = new LocalReportStore(output);
  return async (commitId: string): Promise<ObservedCommit> => {
    const inventory = detectMissingLanguages(plugins);
    const timer = phaseTimer();
    const carried = await savedImports(store, commitId, await savedCommitConfig(store, commitId));
    const key = inspectionKey(profileKey, carried?.key);
    const report = await save(() => inspectWithOptions({ directory, output, source: { commitId }, exclude,
      ignore: config.ignore, plugins, parsers: config.parsers }, { history, deferSummary: true, inventory, progress: timer, threads: threads(), inspectionKey: key, importKey: carried?.key, carried }));
    return { report, missingLanguagePlugins: inventory.results(), times: timer.times() };
  };
}

/** Older packed reports are loaded only when their evidence is needed. */
export async function savedCommitConfig(store: LocalReportStore, id: string, includeLegacy = true): Promise<Report['appliedConfig'] | undefined> {
  try {
    return await store.hasReport({ kind: 'commit', id }) ? await store.savedAppliedConfig(id, includeLegacy) : undefined;
  } catch (error) {
    if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return undefined;
    throw error;
  }
}

interface ObservedCommit {
  readonly report: Report;
  readonly missingLanguagePlugins: readonly MissingLanguagePlugin[];
  readonly times: PhaseTimes;
}

export async function inspectCommits(commits: Iterable<string> | AsyncIterable<string>,
  inspectCommit: (id: string) => Promise<ObservedCommit>, stopped: () => boolean,
  report: (outcome: CommitOutcome) => void | Promise<void>): Promise<void> {
  for await (const commit of commits) {
    if (stopped()) break;
    const outcome = await inspectOne(commit, inspectCommit);
    if (outcome.state === 'failed' && stopped()) break;
    await report(outcome);
  }
}

async function inspectOne(commit: string, inspectCommit: (id: string) => Promise<ObservedCommit>): Promise<CommitOutcome> {
  try {
    const { report, missingLanguagePlugins, times } = await inspectCommit(commit);
    return report.status === 'partial' ? { commit, state: 'partial', missingLanguagePlugins, times, diagnostics: report.diagnostics }
      : { commit, state: 'analyzed', missingLanguagePlugins, times };
  } catch (error) {
    return { commit, state: 'failed', error: error instanceof Error ? error.message : String(error) };
  }
}
