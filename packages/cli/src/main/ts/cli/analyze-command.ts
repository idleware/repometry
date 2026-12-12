import { partialReasons } from '@repometry/core/internal/model/diagnostic-text.js';
import { isRecord } from '@repometry/core/internal/model/plugin-data.js';
import type { Report } from '@repometry/core/internal/model/report.js';
import { legalSummary } from '@repometry/core/internal/model/quality-summary.js';
import { lineProgress, timed } from '@repometry/core/internal/model/progress.js';
import type { CommandProgress } from '@repometry/core/internal/model/progress.js';
import { LocalReportStore } from '@repometry/report/internal/store.js';
import { availableParallelism } from 'node:os';
import { firstParentRange, resolveGitCommit } from '../api/git/git.js';
import { prefetchCommits } from '../api/git/remote-repository.js';
import type { Distribution } from '../compose/distribution.js';
import { inspectWithOptions } from '../compose/inspect.js';
import { inspectionImports, inspectionKey, inspectionProfileKey } from '../compose/inspection-key.js';
import { savedImports } from '../compose/saved-imports.js';
import { detectMissingLanguages, missingLanguageNotice } from '../compose/language-discovery.js';
import type { MissingLanguagePlugin } from '../compose/language-discovery.js';
import type { Invocation } from './arguments.js';
import { fileOption } from './config-path.js';
import { listOption, readInspectionConfig } from './config.js';
import { inspectionInputs } from './imports.js';
import { count } from './numeric-options.js';
import { analyzeCommits } from './range-jobs.js';
import { fileThreads, savedCommitConfig } from './range-inspection.js';
import { parseRange } from './revisions.js';
import type { RevisionRange } from './revisions.js';
import { reportContext, writableStore } from './store.js';

type EmitAnalysis = (value: unknown) => void;

export function runAnalysis(input: Invocation, distribution: Distribution | undefined, emit: EmitAnalysis): Promise<number> {
  const range = input.args[0] === undefined ? undefined : parseRange(input.args[0]);
  if (range) return analyzeRange(input, range, distribution, emit);
  if (input.text('concurrency') !== undefined) throw new Error('--concurrency requires a revision range');
  return analyze(input, distribution, emit);
}

function analyze(input: Invocation, distribution: Distribution | undefined, emit: EmitAnalysis): Promise<number> {
  const progress = lineProgress(line => process.stderr.write(line + '\n'));
  return timed(progress, () => analyzeCommit(input, progress, distribution, emit));
}

async function readSingleAnalysis(input: Invocation, distribution: Distribution | undefined) {
  const { directory, root, store } = await reportContext(input);
  const output = writableStore(store);
  const workingTree = input.flag('working-tree');
  if (workingTree && input.args.length) throw new Error('Choose a revision or --working-tree');
  const skipSaved = input.flag('skip-saved');
  if (workingTree && skipSaved) throw new Error('--skip-saved applies to commits, not --working-tree');
  const { config, configuration } = await readInspectionConfig(root, input, distribution);
  const revision = input.args[0] ?? 'HEAD';
  const { findings, licenseInputs, ...coverage } = await inspectionInputs(input, root, directory, config.imports);
  const importRoot = input.text('import-root');
  if (importRoot && findings.length === 0) throw new Error('--import-root requires a scanner report');
  const findingRoot = importRoot ? await fileOption(input, root, directory, importRoot, 'imports') : undefined;
  const exclude = listOption(input, 'exclude', config.exclude);
  const imports = { ...coverage, licenseInputs, findingInputs: findings, findingRoot };
  return { directory, root, store, output, workingTree, skipSaved, config, configuration, revision, imports, exclude };
}

async function resolveCommitInputs(request: Awaited<ReturnType<typeof readSingleAnalysis>>) {
  const { root, output, config, exclude, imports, workingTree, revision, skipSaved } = request;
  if (workingTree) return { captured: undefined, commit: undefined, skipped: false, carried: undefined, importKey: undefined, key: undefined };
  const captured = await inspectionImports(root, imports);
  const commit = await resolveGitCommit(root, revision);
  const reader = new LocalReportStore(output);
  const saved = !skipSaved && captured !== undefined ? undefined : await savedCommitConfig(reader, commit, captured === undefined);
  const profileKey = inspectionProfileKey(config, exclude);
  const priorImportKey = captured === undefined && typeof saved?.importKey === 'string' ? saved.importKey : undefined;
  const requestedKey = inspectionKey(profileKey, captured?.imports ?? priorImportKey);
  const skipped = skipSaved && saved !== undefined && saved.inspectionKey === requestedKey
    && (captured === undefined || !isRecord(saved.carriedImports));
  const carried = skipped || captured !== undefined ? undefined : await savedImports(reader, commit, saved);
  const importKey = captured?.imports ?? carried?.key;
  const key = inspectionKey(profileKey, importKey);
  return { captured, commit, skipped, carried, importKey, key };
}

async function analyzeCommit(input: Invocation, progress: CommandProgress, distribution: Distribution | undefined, emit: EmitAnalysis): Promise<number> {
  const request = await readSingleAnalysis(input, distribution);
  const { directory, root, store, output, workingTree, config, configuration, imports, exclude } = request;
  const { captured, commit, skipped, carried, importKey, key } = await resolveCommitInputs(request);
  if (commit !== undefined && !skipped) {
    await prefetchCommits(root, [commit]);
    if (input.remote) process.stderr.write(`Analyzing ${commit.slice(0, 7)}.\n`);
  }
  const inventory = detectMissingLanguages(config.plugins);
  const report = skipped ? await store.reader.read({ kind: 'commit', id: commit! })
    : await inspectWithOptions({ directory, output, source: workingTree ? { workingTree: true } : { revision: commit! },
      ...imports, exclude, ignore: config.ignore, plugins: config.plugins, parsers: config.parsers },
      { inventory, progress, inspectionKey: key, importKey, carried, readImportBytes: captured?.readImportBytes, licenseEvidence: captured?.licenseEvidence,
        threads: fileThreads(configuration, availableParallelism(), distribution) });
  announceMissingLanguages(inventory.results());
  emit({ schema: 'urn:repometry:schema:analysis-result:1', ...inspectionSummary(report), ...(skipped ? { skipped: true } : {}),
    store: output });
  if (report.status !== 'partial') return 0;
  announceReasons(report.diagnostics);
  return 2;
}

function analyzeRange(input: Invocation, range: RevisionRange, distribution: Distribution | undefined, emit: EmitAnalysis): Promise<number> {
  const progress = lineProgress(line => process.stderr.write(line + '\n'));
  return timed(progress, () => analyzeCommitRange(input, range, progress, distribution, emit), ({ commits }) => ({ commits, summed: true }))
    .then(({ code }) => code);
}

async function analyzeCommitRange(input: Invocation, range: RevisionRange, progress: CommandProgress, distribution: Distribution | undefined,
  emit: EmitAnalysis): Promise<{ code: number; commits: number }> {
  const { directory, root, store } = await reportContext(input);
  const output = writableStore(store);
  const concurrency = rangeConcurrency(input);
  const { config, configuration } = await readInspectionConfig(root, input, distribution);
  if (config.imports.length) process.stderr.write('Imports from the config describe one checkout and are skipped for a range.\n');
  const { base, head, commits } = await firstParentRange(root, range.base, range.head);
  if (!commits.length) process.stderr.write(`No commits in ${range.base}..${range.head}.\n`);
  if (commits.length) process.stderr.write(base ? `Analyzing ${commits.length} commits.\n`
    : `${range.base} is before the first commit; analyzing all ${commits.length} commits.\n`);
  const exclude = listOption(input, 'exclude', config.exclude);
  const inspection = { directory, output, exclude, profileKey: inspectionProfileKey(config, exclude) };
  const { interrupted, missingLanguagePlugins, diagnostics, ...results } = await analyzeCommits(commits, {
    inspection, config, configuration,
    // Workers need the distribution module to recreate its executable plugins.
    concurrency: distribution !== undefined && distribution.moduleUrl === undefined ? 1 : concurrency,
    distribution,
    skipSaved: input.flag('skip-saved'), progress,
  });
  announceMissingLanguages(missingLanguagePlugins);
  emit({ schema: 'urn:repometry:schema:analyze-range:1', range: base ? `${base}..${head}` : head,
    ...results, store: output });
  announceReasons(diagnostics);
  return { commits: results.analyzed.length, code: rangeExitCode(interrupted, commits.length, results) };
}

function rangeConcurrency(input: Invocation): number | undefined {
  if (input.flag('working-tree')) throw new Error('Choose a range or --working-tree');
  if (input.many('import').length) throw new Error('--import describes one checkout and cannot be used with a range');
  if (input.text('import-root')) throw new Error('--import-root requires a scanner report');
  return count(input.text('concurrency'), '--concurrency', 1);
}

function rangeExitCode(interrupted: boolean, commits: number, results: Pick<Awaited<ReturnType<typeof analyzeCommits>>, 'failed' | 'partial'>): number {
  if (interrupted) return 130;
  if (commits > 0 && results.failed.length === commits) return 1;
  return results.failed.length || results.partial.length ? 2 : 0;
}

function announceReasons(diagnostics: Report['diagnostics']): void {
  for (const line of partialReasons(diagnostics)) process.stderr.write(line + '\n');
}

function announceMissingLanguages(hints: readonly MissingLanguagePlugin[]): void {
  for (const hint of hints) process.stderr.write(missingLanguageNotice(hint) + '\n');
}

export function inspectionSummary(report: Report): {
  subject: Report['subject'];
  generatedAt: Report['generatedAt'];
  status: Report['status'];
  scope: Report['scope'];
  measurements: number;
  diagnostics: number;
  legal?: NonNullable<ReturnType<typeof legalSummary>>;
} {
  const legal = legalSummary(report);
  return { subject: report.subject, generatedAt: report.generatedAt, status: report.status, scope: report.scope,
    measurements: report.measurements.length, diagnostics: report.diagnostics.length, ...(legal === undefined ? {} : { legal }) };
}
