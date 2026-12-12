import { execute } from '../../engine/execute.js';
import type { Outcome } from '../../engine/execute.js';
import type { PlannedOperation } from '../../engine/plan.js';
import type { Product } from '../../engine/plugin.js';
import { codeStructure } from '../../model/code-structure.js';
import type { CodeStructure } from '../../model/code-structure.js';
import { sourceFile } from '../../model/snapshot.js';
import type { SourceFile } from '../../model/source.js';
import type { AnalysisLanguages } from './languages.js';
import { filePlan, filesStep } from './phases.js';

export type { Outcome } from '../../engine/execute.js';

/** A file to inspect with its plan, which `plan` names for the scheduler to rebuild: provider, inspections and claiming plugins. */
export interface FileJob {
  readonly file: SourceFile;
  readonly plan: string;
  readonly tasks: readonly PlannedOperation[];
  /** Runs one scan-only inspection and has no language provider. */
  readonly scanOnly: boolean;
  readonly facts: CodeStructure | undefined;
}

/** Runs a file's plan on its bytes and, when a repository provider read it, its structure. */
export function executeFile(file: SourceFile, tasks: readonly PlannedOperation[], facts: CodeStructure | undefined): Promise<ReadonlyMap<string, Outcome>> {
  const products = new Map<string, Product>([['file', { contract: sourceFile.id, value: file }]]);
  if (facts) products.set('syntax', { contract: codeStructure.id, value: facts });
  return execute(tasks, products);
}

/** Rebuilds the plans sent to a file worker from the plugins it loaded. */
export function createFileRunner(languages: AnalysisLanguages) {
  const step = filesStep(languages);
  const plans = new Map<string, readonly PlannedOperation[]>();
  return (file: SourceFile, key: string, keys: readonly string[], facts: CodeStructure | undefined) => {
    let tasks = plans.get(key);
    if (tasks === undefined) {
      const [providerKey, inspectionKeys, pluginIds] = JSON.parse(key) as [string | null, string[], string[]];
      const provider = providerKey === null ? undefined : languages.providers.find(({ key }) => key === providerKey);
      const inspections = inspectionKeys.map(id => step.inspections.find(({ key }) => key === id));
      const plugins = pluginIds.map(id => step.candidates.find(plugin => plugin.id === id));
      if ((providerKey !== null && !provider) || inspections.includes(undefined) || plugins.includes(undefined)) {
        throw new Error('A file thread loaded different plugins: ' + key);
      }
      tasks = filePlan(provider, inspections as NonNullable<(typeof inspections)[number]>[], plugins as NonNullable<(typeof plugins)[number]>[]);
      plans.set(key, tasks);
    }
    if (tasks.length !== keys.length || tasks.some(({ key }, index) => key !== keys[index])) {
      throw new Error('A file thread planned different operations: ' + key);
    }
    return executeFile(file, tasks, facts);
  };
}

export interface FileRun {
  /** The outcomes of the job at this index, once a thread has inspected it. */
  outcomes(index: number): Promise<ReadonlyMap<string, Outcome>>;
  close(): Promise<void>;
}

/** Starts the jobs on threads and reports how many are done so far. */
export type StartFiles = (jobs: readonly FileJob[], done: (count: number) => void) => FileRun | undefined;
