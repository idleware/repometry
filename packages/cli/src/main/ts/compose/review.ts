import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findMergeBase } from '../api/git/changes.js';
import { GitBlobReader, resolveGitCommit } from '../api/git/git.js';
import { readLineChanges } from '../api/git/line-changes.js';
import { coverageEntries, hasCoverageInputs } from '../api/import/lcov-files.js';
import type { CoverageInputs } from '../api/import/lcov-files.js';
import type { Plugin } from '@repometry/core/internal/engine/plugin.js';
import type { LineChanges } from '@repometry/core/internal/model/changes.js';
import type { FindingIgnoreRule } from '@repometry/core/internal/model/ignore-rule.js';
import type { PullReview } from '@repometry/core/internal/model/pull-review.js';
import type { Report } from '@repometry/core/internal/model/report.js';
import {
  checkOptions, projectReview, type ReviewOptions, type SourceLines,
} from '@repometry/core/internal/review.js';
import { withLicenseChanges } from './built-ins.js';
import { silentProgress } from '@repometry/core/internal/model/progress.js';
import type { Progress } from '@repometry/core/internal/model/progress.js';
import type { FileThreads } from './file-threads.js';
import { measureChangedLines } from './diff-coverage.js';
import { HistoryCache } from './history-cache.js';
import { inspectWithOptions } from './inspect.js';
import type { FileCoverage } from '@repometry/core/internal/model/diff-coverage.js';
import type { ParserOrder } from '@repometry/core/internal/analysis-configuration.js';

export { projectReview, reviewExitCode, reviewReason } from '@repometry/core/internal/review.js';

export interface ReviewRequest extends ReviewOptions, CoverageInputs {
  /** The repository root. */
  readonly directory: string;
  readonly base: string;
  readonly revision?: string;
  readonly exclude?: readonly string[];
  readonly ignore?: readonly FindingIgnoreRule[];
  readonly plugins?: readonly Plugin[];
  readonly parsers?: ParserOrder;
  /** The settings that shaped both inspections, which keeps the second one's reuse of unchanged files honest. */
  readonly profile?: unknown;
  /** The settings file's repository path; a change to it is noted. */
  readonly profilePath?: string;
  readonly profileFromMergeBase?: boolean;
}

/**
 * Analyses the merge base and the head with the same settings and reports what the change did on the lines it changed.
 * Neither inspection is saved, and the repository's own store is not read.
 */
export async function review(request: ReviewRequest): Promise<PullReview> {
  checkOptions(request);
  const revisions = await resolveReviewRevisions(request.directory, request.base, request.revision);
  return (await reviewResolved(request, revisions)).report;
}

export async function resolveReviewRevisions(directory: string, base: string, revision = 'HEAD') {
  const [head, requested] = await Promise.all([resolveGitCommit(directory, revision),
    resolveGitCommit(directory, base).catch((error: unknown) => {
      throw new Error((error instanceof Error ? error.message : String(error)) + '. A review needs the base history: fetch it, '
        + 'with a full Git checkout.', { cause: error });
    })]);
  return { head, mergeBase: await findMergeBase(directory, requested, head) };
}

interface ResolvedReview {
  readonly report: PullReview;
  readonly changes: LineChanges;
  readonly coverage: readonly FileCoverage[];
  readonly inspections: { readonly head: Report; readonly base: Report };
}

export async function reviewResolved(request: ReviewRequest, { head, mergeBase }: { head: string; mergeBase: string },
  { progress = silentProgress, threads }: { readonly progress?: Progress; readonly threads?: FileThreads } = {}): Promise<ResolvedReview> {
  const { directory, exclude, ignore, plugins, parsers } = request;
  const inputs: CoverageInputs = Object.fromEntries(coverageEntries(request));
  const withCoverage = hasCoverageInputs(inputs);
  checkOptions(request);
  // Neither inspection is saved, so the store they need a path for never exists.
  const output = join(tmpdir(), `repometry-review-${randomUUID()}`);
  const history = new HistoryCache(request.profile);
  const inspectCommit = (id: string, coverage: boolean) => inspectWithOptions({ directory, output, source: { revision: id }, exclude, ignore, plugins, parsers,
    ...coverage ? inputs : {} }, { history, save: false, recordChurn: false, progress, threads });
  const base = await inspectCommit(mergeBase, false);
  const headReport = await inspectCommit(head, true);
  progress.phase('Comparing the two commits.', 'comparing');
  const changes = await readLineChanges(directory, mergeBase, head);
  const coverage = withCoverage
    ? await measureChangedLines({ directory, base: mergeBase, revision: head, ...inputs, exclude, ignore, plugins, parsers }) : null;
  const sources = { base: await sourceLines(directory, mergeBase, changes, 'previous'), head: await sourceLines(directory, head, changes, 'path') };
  const settingsChanged = request.profilePath !== undefined
    && changes.files.some(file => file.path === request.profilePath || file.previous === request.profilePath);
  const report = projectReview(request, { requestedBase: request.base, base, head: withLicenseChanges(base, headReport, changes),
    changes, sources, coverage, settingsChanged, settingsFromMergeBase: request.profileFromMergeBase });
  return { report, changes, coverage: coverage?.report.files ?? [], inspections: { head: headReport, base } };
}

/** The text of one side's changed files, which scope and matching read line by line. */
async function sourceLines(directory: string, commit: string, changes: LineChanges, side: 'path' | 'previous'): Promise<SourceLines> {
  const paths = changes.files.flatMap(file => file[side] === null || file.whole ? [] : [file[side]!]);
  const blobs = await new GitBlobReader(directory).read(paths.map(path => `${commit}:${path}`));
  const texts = new Map(paths.map((path, index) => [path, blobs[index]?.toString('utf8').split('\n').map(line => line.replace(/\r$/, ''))]));
  return { line: (path, line) => line >= 1 ? texts.get(path)?.[line - 1] : undefined };
}
