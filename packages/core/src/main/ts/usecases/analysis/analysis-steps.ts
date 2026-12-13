import { execute } from '../../engine/execute.js';
import type { Outcome } from '../../engine/execute.js';
import { plan } from '../../engine/plan.js';
import type { PlannedOperation } from '../../engine/plan.js';
import type { Plugin, Product } from '../../engine/plugin.js';
import { cloneSources as cloneSourcesContract } from '../../model/clone-source.js';
import { ruleCategoryMeasures, structureCodeLines } from '../../model/code-structure.js';
import type { CodeStructure } from '../../model/code-structure.js';
import { licenseFiles } from '../../model/license-evidence.js';
import { foreignCode } from '../../model/foreign-code.js';
import { projectLicenseFiles } from '../../model/project-license.js';
import { lcovInput } from '../../model/coverage-input.js';
import { sourceLineCounts } from '../../model/snapshot.js';
import { isClaimedText, maxClaimedFileBytes } from '../../model/source.js';
import { sourceExclusionMatcher } from '../../profile/exclusions.js';
import type { AnalysisInput } from '../inspect.js';
import { oversizedClaim } from './analysis-results.js';
import type { AnalysisResults } from './analysis-results.js';
import { executeFile } from './file-execution.js';
import type { FileJob, StartFiles } from './file-execution.js';
import { canReuseBatch, reusableOutcomes } from './history-cache.js';
import type { HistoryFiles } from './history-cache.js';
import { filePlan } from './phases.js';
import type { AnalysisSources, Inspection, SelectedSource, Step } from './phases.js';
import { pluginRegistration } from './registered-plugin.js';
import { unmeasuredStructure } from './structure-measures.js';
import { silentProgress } from '../../model/progress.js';
import type { Progress } from '../../model/progress.js';

export { collectRepositorySyntax, inspectRepositories } from './repository-inspection.js';

// The steps of an analysis in run order. Each runs what the phases chose for it; none decides what runs where.

/** A parsed file's structure, kept for the inspections after the files, and the plugin that parsed it. */
type ParsedFile = Readonly<{ path: string; structure: CodeStructure; parser: string }>;

/** The plan of a file the first provider parses and nothing claims, recorded before any file so the records keep their order. */
export function defaultFilePlan(sources: AnalysisSources): readonly PlannedOperation[] {
  const [provider] = sources.languages.providers;
  if (!provider || !sources.sources.some(source => source.provider === provider)) return [];
  // Language plugins claim the files they parse, so only the first provider's plugin and those without claims are left.
  const unclaimed = ({ claims, providesLanguages, id }: Plugin) => (!claims && !providesLanguages) || id === provider?.plugin.id;
  return filePlan(provider, sources.steps.files.inspections.filter(({ parsed, plugin }) => parsed && unclaimed(plugin)),
    sources.steps.files.candidates.filter(unclaimed));
}

/** A file to inspect: its plan, the structure a repository provider read, and the outcomes a previous commit left for its blob. */
type FileWork = FileJob & Readonly<{ source: SelectedSource; history: HistoryFiles | undefined; saved: ReadonlyMap<string, Outcome> | undefined;
  threadable: boolean }>;

/**
 * Runs each file's inspections, with its provider's parse unless the repository syntax already read the file. Given threads,
 * the files that need running spread over them; the outcomes are recorded in file order whichever thread runs them.
 */
export async function inspectFiles(sources: AnalysisSources, batchFacts: ReadonlyMap<string, CodeStructure>,
  results: AnalysisResults, { history, progress = silentProgress, startFiles }: {
    readonly history?: HistoryFiles;
    readonly progress?: Progress;
    readonly startFiles?: StartFiles;
  } = {}): Promise<ParsedFile[]> {
  const files = planFileInspections(sources, batchFacts, results, history);
  const threaded = files.flatMap(({ work }) => work !== undefined && work.saved === undefined && work.threadable ? [work] : []);
  const step = (done: number) => progress.step(done, files.length, 'files inspected');
  const run = startFiles?.(threaded, done => step(files.length - threaded.length + done));
  const index = new Map(run ? threaded.map((work, position) => [work, position]) : []);
  const parsed: ParsedFile[] = [];
  try {
    for (const [position, { path, oversized, work }] of files.entries()) {
      if (!run) step(position);
      if (oversized) results.diagnostics.push(oversizedClaim(path));
      if (!work) continue;
      const { source: { provider }, tasks, facts, saved } = work;
      const job = index.get(work);
      const outcomes = saved ?? await (job === undefined ? executeFile(work.file, tasks, facts) : run!.outcomes(job));
      if (saved || reusableOutcomes(outcomes)) work.history?.retain(path, { outcomes });
      const structure = facts ?? parsedStructure(provider && outcomes.get(provider.key));
      if (structure) parsed.push(recordParsed({ path, structure, parser: provider!.plugin.id }, results, sources.plugins));
      for (const task of tasks) results.record(task, outcomes.get(task.key)!, path);
    }
  } finally {
    await run?.close();
  }
  return parsed;
}

function planFileInspections(sources: AnalysisSources, batchFacts: ReadonlyMap<string, CodeStructure>,
  results: AnalysisResults, history: HistoryFiles | undefined) {
  const plans = new Map<string, readonly PlannedOperation[]>();
  // A process plugin's operation stays on this thread.
  const processPlugins = new Set(sources.plugins.filter(plugin => pluginRegistration(plugin)?.image !== undefined).map(({ id }) => id));
  return sources.sources.map(source => {
    const { file, provider } = source;
    const { inspections, oversized } = fileInspections(source, sources.steps.files);
    if (!provider && !inspections.length) return { path: file.path, oversized };
    const { plan, tasks, plugins } = findFilePlan(sources, source, inspections, plans, results);
    const facts = batchFacts.get(file.path);
    const reusable = provider?.batch && (!facts || !canReuseBatch(provider)) ? undefined : history;
    const scanOnly = provider === undefined && tasks.length === 1 && inspections[0]?.plugin.claims?.scanOnly === true;
    const work: FileWork = { source, file, plan, tasks, facts, scanOnly, history: reusable, saved: reusable?.read(file.path)?.outcomes,
      threadable: !plugins.some(({ id }) => processPlugins.has(id)) };
    return { path: file.path, oversized, work };
  });
}

/** Runs the inspections that read what the files phase gathered: clone sources and, when given, the coverage input. */
export async function inspectAfterFiles({ coverage: input, excludedPaths = [], snapshot, ignoresCoverage, repositoryRoot }: AnalysisInput,
  sources: AnalysisSources, parsed: readonly ParsedFile[], results: AnalysisResults): Promise<void> {
  const clones = parsed.flatMap(({ structure: { clones }, parser }) => clones ? [{ ...clones, scheme: clones.scheme ?? parser }] : []);
  const products = new Map<string, Product>([['sources', { contract: cloneSourcesContract.id, value: clones }]]);
  if (sources.licenseInputs.length) {
    const value = sources.licenseInputs.map(file => repositoryRoot === undefined || file.format !== undefined ? file : { ...file, repositoryRoot });
    products.set('licenseFiles', { contract: licenseFiles.id, value });
  }
  if (sources.projectLicenseInputs.length) products.set('projectLicenseFiles', { contract: projectLicenseFiles.id, value: sources.projectLicenseInputs });
  if (snapshot.foreignCode) products.set('foreignCode', { contract: foreignCode.id, value: snapshot.foreignCode });
  if (input !== undefined) {
    const unclassified = new Set([...results.unmeasured].filter(([, missing]) => missing.includes('codeLines')).map(([path]) => path));
    const excludes = sourceExclusionMatcher(excludedPaths, snapshot.generatedExcluded);
    const codeLines = parsed.flatMap(({ path, structure }) => {
      const lines = structureCodeLines(structure);
      return lines === undefined ? [] : [[path, new Set(lines)] as const];
    });
    const functionBodies = parsed.flatMap(({ path, structure: { functionBodies } }) => functionBodies ? [[path, functionBodies] as const] : []);
    products.set('lcov', { contract: lcovInput.id, value: { text: input.text, root: input.sourceRoot,
      sourceLines: sourceLineCounts(sources.sourceFiles), codeLines: new Map(codeLines), unclassified,
      functionBodies: new Map(functionBodies), excludes: (path: string) => excludes(path) || ignoresCoverage?.(path) === true || sources.unavailableFiles.has(path) } });
  }
  const { candidates, inspections } = sources.steps.afterFiles;
  const tasks = plan({ plugins: candidates, select: inspections.map(({ key }) => key),
    inputs: new Map([...products].map(([port, { contract }]) => [port, contract])) });
  const outcomes = await execute(tasks, products);
  for (const task of tasks) {
    results.remember(task);
    results.record(task, outcomes.get(task.key)!);
  }
}

function parsedStructure(outcome: Outcome | undefined): CodeStructure | undefined {
  return outcome?.state === 'completed' ? outcome.product.value as CodeStructure : undefined; // execute() checked the contract
}

/**
 * The inspections that run on a file. Those that run because their plugin claims it need a text file under the size limit;
 * `oversized` marks a claimed text file over it. A binary file is skipped whatever its size.
 */
function fileInspections({ file, provider }: SelectedSource, { matching }: Step) {
  const matched = matching(file.path, provider !== undefined);
  const oversized = matched.some(({ parsed }) => !parsed) && file.bytes.byteLength > maxClaimedFileBytes
    && isClaimedText(file.bytes, file.bytes.byteLength);
  return { oversized, inspections: isClaimedText(file.bytes) ? matched : matched.filter(({ parsed }) => parsed) };
}

/** A file's plan, shared by the files with the same provider, inspections and claiming plugins, which its key names. */
function findFilePlan(sources: AnalysisSources, { file, provider }: SelectedSource, inspections: readonly Inspection[],
  plans: Map<string, readonly PlannedOperation[]>, results: AnalysisResults) {
  // A consumer runs only where its producer may: the planner chooses from the plugins that claim the file.
  const plugins = sources.steps.claiming(file.path);
  const plan = JSON.stringify([provider?.key ?? null, inspections.map(({ key }) => key), plugins.map(({ id }) => id)]);
  const cached = plans.get(plan);
  if (cached) return { plan, tasks: cached, plugins };
  const tasks = filePlan(provider, inspections, plugins);
  plans.set(plan, tasks);
  for (const task of tasks) {
    const consumesBatch = provider?.batch && [...task.inputs.values()].some(input => 'external' in input && input.external === 'syntax');
    results.remember(task, consumesBatch ? provider.key : undefined);
  }
  return { plan, tasks, plugins };
}

/** Records a parsed file and, for each measure it lacks, a skip of the rules that need the measure. */
function recordParsed(file: ParsedFile, results: AnalysisResults, plugins: readonly Plugin[]): ParsedFile {
  const { path } = file;
  results.parsed.add(path);
  const unmeasured = unmeasuredStructure(file.structure);
  if (unmeasured.length) results.unmeasured.set(path, unmeasured);
  for (const plugin of plugins) {
    const rules = plugin.rules?.filter(({ category }) => unmeasured.some(measure => ruleCategoryMeasures[category] === measure))
      .map(({ id }) => id) ?? [];
    if (rules.length) results.ruleSkips.push({ path, plugin: plugin.id, rules, reason: 'unmeasured' });
  }
  return file;
}
