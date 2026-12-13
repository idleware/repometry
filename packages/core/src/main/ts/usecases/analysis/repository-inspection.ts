import { execute, type Outcome } from '../../engine/execute.js';
import { plan, type PlannedOperation } from '../../engine/plan.js';
import { codeStructures, type CodeStructure } from '../../model/code-structure.js';
import { sourceFiles } from '../../model/snapshot.js';
import { isClaimedText, type SourceFile } from '../../model/source.js';
import type { AnalysisResults } from './analysis-results.js';
import { canReuseBatch, type HistoryFiles } from './history-cache.js';
import { analysisPhases, phaseInputs, type AnalysisSources, type Step } from './phases.js';

const { repository: repositoryPhase } = analysisPhases(false);

/** Runs each language parsed over the repository on its files, with the plugin's other repository operations. */
export async function collectRepositorySyntax(sources: AnalysisSources, results: AnalysisResults, history?: HistoryFiles) {
  const facts = new Map<string, CodeStructure>();
  for (const { provider, ...step } of sources.steps.repositorySyntax) {
    const files = sources.sources.filter(source => source.provider === provider).map(({ file }) => file);
    if (!files.length) continue;
    const reusable = canReuseBatch(provider) ? history : undefined;
    const outcomes = await runRepository(step, files, [provider.key, ...step.inspections.map(({ key }) => key)], results, reusable);
    const syntax = outcomes.get(provider.key); // execute() checked its value against the contract
    if (syntax?.state === 'completed') collectFacts(facts, syntax.product.value as CodeStructure[], files, provider.key, results);
  }
  return facts;
}

/** Runs every other repository inspection on the files its plugin claims. */
export async function inspectRepositories(sources: AnalysisSources, results: AnalysisResults): Promise<void> {
  const step = sources.steps.repository;
  for (const plugin of new Set(step.inspections.map(({ plugin }) => plugin))) {
    const inspections = step.inspections.filter(inspection => inspection.plugin === plugin);
    const files = sources.sources.map(({ file }) => file).filter(file => inspections[0]!.matches(file.path, false) && isClaimedText(file.bytes));
    if (files.length) await runRepository(step, files, inspections.map(({ key }) => key), results);
  }
}

async function runRepository({ candidates }: Step, files: readonly SourceFile[], select: readonly string[],
  results: AnalysisResults, history?: HistoryFiles) {
  const tasks = plan({ plugins: candidates, select, inputs: phaseInputs(repositoryPhase) });
  const outcomes = history && tasks.length === 1
    ? await runIndependentProvider(tasks[0]!, files, history) : await executeRepository(tasks, files);
  const paths = files.map(({ path }) => path);
  for (const task of tasks) {
    results.remember(task);
    results.record(task, outcomes.get(task.key)!, undefined, paths);
  }
  return outcomes;
}

function executeRepository(tasks: readonly PlannedOperation[], files: readonly SourceFile[]) {
  return execute(tasks, new Map([['files', { contract: sourceFiles.id, value: files }]]));
}

async function runIndependentProvider(task: PlannedOperation, files: readonly SourceFile[], history: HistoryFiles): Promise<ReadonlyMap<string, Outcome>> {
  const saved = new Map(files.flatMap(({ path }) => {
    const syntax = history.read(path)?.syntax;
    return syntax === undefined ? [] : [[path, syntax] as const];
  }));
  const missing = files.filter(({ path }) => !saved.has(path));
  const outcomes = missing.length === 0 ? undefined : await executeRepository([task], missing);
  const fresh = outcomes === undefined ? [] : successfulBatch(outcomes.get(task.key), missing);

  // Preserve complete-batch diagnostics if an incremental run produces incomplete facts or a warning.
  if (!fresh) return saved.size ? executeRepository([task], files) : outcomes!;
  for (const syntax of fresh) saved.set(syntax.path, syntax);
  const values = files.map(({ path }) => saved.get(path)!);
  const { output } = task.operation;
  if (missing.length !== files.length && (!output.accepts(values) || (task.validateOutput && !task.validateOutput(values)))) {
    return executeRepository([task], files);
  }
  for (const syntax of values) history.retain(syntax.path, { syntax });
  return missing.length === files.length ? outcomes! : new Map([[task.key, {
    state: 'completed', product: { contract: output.id, value: values },
  }]]);
}

function successfulBatch(outcome: Outcome | undefined, files: readonly SourceFile[]) {
  if (outcome?.state !== 'completed' || outcome.diagnostics?.length || !codeStructures.accepts(outcome.product.value)) return;
  const values = outcome.product.value;
  const paths = new Set(files.map(({ path }) => path));
  if (values.length === paths.size && values.every(({ path }) => paths.has(path))) return values;
}

function collectFacts(target: Map<string, CodeStructure>, values: readonly CodeStructure[], files: readonly SourceFile[],
  operation: string, results: AnalysisResults): void {
  const planned = new Set(files.map(({ path }) => path));
  if (values.some(({ path }) => !planned.has(path))) {
    results.diagnostics.push({ operation, state: 'failed', message: 'Language provider returned a path outside its inputs' });
    return;
  }
  for (const facts of values) target.set(facts.path, facts);
  for (const path of planned) {
    if (!target.has(path)) results.diagnostics.push({ operation, state: 'failed', path, message: 'Language provider returned no structure for this file' });
  }
}
