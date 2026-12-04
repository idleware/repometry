import { execute } from '../../engine/execute.js';
import type { Outcome } from '../../engine/execute.js';
import type { OperationCacheOptions } from '../../engine/operation-cache.js';
import type { PlannedOperation } from '../../engine/plan.js';
import type { Product } from '../../engine/plugin.js';
import { codeStructure } from '../../model/code-structure.js';
import type { CodeStructure } from '../../model/code-structure.js';
import { sourceFile } from '../../model/snapshot.js';
import type { SourceFile } from '../../model/source.js';

/** A file to inspect with its plan, which `plan` names for the scheduler to rebuild: provider, inspections and claiming plugins. */
export interface FileJob {
  readonly file: SourceFile;
  readonly plan: string;
  readonly tasks: readonly PlannedOperation[];
  readonly facts: CodeStructure | undefined;
}

/** Runs a file's plan on its bytes and, when a repository provider read it, its structure. */
export function executeFile(file: SourceFile, tasks: readonly PlannedOperation[], facts: CodeStructure | undefined,
  cache?: OperationCacheOptions): Promise<ReadonlyMap<string, Outcome>> {
  const products = new Map<string, Product>([['file', { contract: sourceFile.id, value: file }]]);
  if (facts) products.set('syntax', { contract: codeStructure.id, value: facts });
  return execute(tasks, products, cache);
}

export interface FileRun {
  /** The outcomes of the job at this index, once a thread has inspected it. */
  outcomes(index: number): Promise<ReadonlyMap<string, Outcome>>;
  close(): Promise<void>;
}

/** Starts the jobs on threads and reports how many are done so far. */
export type StartFiles = (jobs: readonly FileJob[], done: (count: number) => void) => FileRun | undefined;
