import { codeStructure, codeStructures } from '../model/code-structure.js';
import type { DataContract, InspectionInputs, Product } from './plugin.js';
import type { InputBinding, PlannedOperation } from './plan.js';

/**
 * Why an operation failed. `invalid-input`: a language parser threw a `SyntaxError`, rejecting its input. The same bytes and
 * the same parser give the same failure, so it is a fact about the input, like a result. `error`: anything else, such as a
 * crash, a timeout or a failed process, which may not repeat.
 */
type FailureKind = 'invalid-input' | 'error';

export type Outcome =
  | { readonly state: 'completed'; readonly product: Product; readonly diagnostics?: readonly { message: string; path?: string }[] }
  | { readonly state: 'failed'; readonly kind: FailureKind; readonly reason: string }
  | { readonly state: 'blocked'; readonly reason: string };

export async function execute(plan: readonly PlannedOperation[], external: ReadonlyMap<string, Product>): Promise<ReadonlyMap<string, Outcome>> {
  const results = new Map<string, Outcome>();
  for (const task of plan) {
    const inputs = new Map<string, Product>();
    const missing: string[] = [];
    for (const [name, binding] of task.inputs) {
      const product = boundProduct(binding, external, results);
      if (product) inputs.set(name, product);
      else missing.push(name);
    }

    results.set(task.key, missing.length
      ? { state: 'blocked', reason: `Unavailable inputs: ${missing.join(', ')}` }
      : await runTask(task, inputs));
  }
  return results;
}

function boundProduct(binding: InputBinding,
  external: ReadonlyMap<string, Product>, results: ReadonlyMap<string, Outcome>): Product | undefined {
  if ('external' in binding) return external.get(binding.external);
  const producer = results.get(binding.operation);
  return producer?.state === 'completed' ? producer.product : undefined;
}

async function runTask(task: PlannedOperation, inputs: ReadonlyMap<string, Product>): Promise<Outcome> {
  try {
    const { operation, validateOutput } = task;
    for (const [name, contract] of Object.entries(operation.inputs)) readInput(inputs, name, contract);
    const diagnostics: { message: string; path?: string }[] = [];
    const context: InspectionInputs = {
      read: (port, contract) => {
        if (!Object.hasOwn(operation.inputs, port) || operation.inputs[port]?.id !== contract.id) {
          throw new Error(`Undeclared input contract: ${port} (${contract.id})`);
        }
        return readInput(inputs, port, contract);
      },
      emitDiagnostic: (message, path) => diagnostics.push(path === undefined ? { message } : { message, path }),
    };
    const value = await operation.execute(context);
    const { output } = operation;
    if (!output.accepts(value)) throw new Error(`Invalid output for ${output.id}`);
    if (validateOutput && !validateOutput(value)) throw new Error(`Output violates the schema for ${output.id}`);
    return { state: 'completed', product: { contract: output.id, value }, ...(diagnostics.length ? { diagnostics } : {}) };
  } catch (error) {
    return { state: 'failed', kind: failureKind(task, error), reason: error instanceof Error ? error.message : String(error) };
  }
}

/** Only a parse, a provider of code structure, reports invalid input, with a `SyntaxError`. A process plugin fails with other errors. */
function failureKind({ operation }: PlannedOperation, error: unknown): FailureKind {
  const parses = operation.role === 'provider' && (operation.output.id === codeStructure.id || operation.output.id === codeStructures.id);
  return parses && error instanceof SyntaxError ? 'invalid-input' : 'error';
}

function readInput<T>(inputs: ReadonlyMap<string, Product>, port: string, contract: DataContract<T>): T {
  const product = inputs.get(port);
  if (!product || product.contract !== contract.id || !contract.accepts(product.value)) {
    throw new Error(`Invalid input: ${port} (${contract.id})`);
  }
  return product.value;
}
