import { Ajv2020 } from 'ajv/dist/2020.js';
import { isJsonValue } from '../model/plugin-data.js';
import { pluginApi } from './plugin.js';
import type { Operation, Plugin, ProductDeclaration } from './plugin.js';
import { manifestProducts } from './manifest.js';

export type InputBinding = { readonly external: string } | { readonly operation: string };

export interface PlanRequest {
  readonly plugins: readonly Plugin[];
  readonly select: readonly string[];
  readonly inputs: ReadonlyMap<string, string>;
  readonly bindings?: ReadonlyMap<string, Readonly<Record<string, InputBinding>>>;
}

export interface PlannedOperation {
  readonly key: string;
  readonly operation: Operation;
  readonly inputs: ReadonlyMap<string, InputBinding>;
  readonly declaration?: ProductDeclaration;
  readonly validateOutput?: (value: unknown) => boolean;
  readonly cacheIdentity?: string;
}


interface IndexedOperation {
  readonly operation: Operation;
  readonly declaration: ProductDeclaration;
  readonly cacheIdentity?: string;
}

type OperationIndex = ReadonlyMap<string, IndexedOperation>;

const operationScopes = new Set<string | undefined>([undefined, 'file', 'repository']);

export function plan(request: PlanRequest): readonly PlannedOperation[] {
  const index = indexOperations(request.plugins);
  const resolved = new Map<string, PlannedOperation>();
  const path: string[] = [];

  function visit(key: string): void {
    const cycle = path.indexOf(key);
    if (cycle >= 0) throw new Error(`Plugin dependency cycle: ${[...path.slice(cycle), key].join(' -> ')}`);
    if (resolved.has(key)) return;
    const indexed = index.get(key);
    if (!indexed) throw new Error(`Unknown operation: ${key}`);

    path.push(key);
    const inputs = new Map<string, InputBinding>();
    const declared = request.bindings?.get(key) ?? {};
    const unknown = Object.keys(declared).find(name => !Object.hasOwn(indexed.operation.inputs, name));
    if (unknown !== undefined) throw new Error(`Unknown input port: ${key}.${unknown}`);
    for (const [name, contract] of Object.entries(indexed.operation.inputs)) {
      const binding = bindInput(request.inputs, index, `${key}.${name}`, contract.id, explicitBinding(declared, name));
      if ('operation' in binding) visit(binding.operation);
      inputs.set(name, binding);
    }
    path.pop();
    resolved.set(key, plannedOperation(key, indexed, inputs));
  }

  for (const key of request.select) visit(key);
  return [...resolved.values()];
}

function explicitBinding(declared: Readonly<Record<string, InputBinding>>, name: string): InputBinding | undefined {
  return Object.hasOwn(declared, name) ? declared[name] : undefined;
}

function bindInput(inputs: PlanRequest['inputs'], index: OperationIndex, port: string, contract: string,
  explicit: InputBinding | undefined): InputBinding {
  const candidates = explicit ? [explicit] : candidatesFor(contract, inputs, index);
  const binding = candidates[0];
  if (!binding) throw new Error(`Missing input ${port} (${contract})`);
  if (candidates.length > 1) throw new Error(`Ambiguous input ${port} (${contract})`);
  if (('external' in binding) === ('operation' in binding)) throw new Error(`Expected one binding for ${port}`);
  const actual = 'external' in binding ? inputs.get(binding.external) : index.get(binding.operation)?.operation.output.id;
  if (actual !== contract) throw new Error(`Incompatible input ${port}: expected ${contract}, got ${actual ?? 'missing'}`);
  return binding;
}

function plannedOperation(key: string, { operation, declaration, cacheIdentity }: IndexedOperation,
  inputs: ReadonlyMap<string, InputBinding>): PlannedOperation {
  return { key, operation, inputs, declaration,
    ...(declaration.schema === undefined ? {} : { validateOutput: validateSchema(declaration.schema, key) }),
    ...(cacheIdentity === undefined ? {} : { cacheIdentity }) };
}

function validateSchema(schema: NonNullable<ProductDeclaration['schema']>, key: string): (value: unknown) => boolean {
  try {
    return new Ajv2020().compile(schema);
  } catch (error) {
    throw new Error(`Invalid product schema for ${key}`, { cause: error });
  }
}

function indexOperations(plugins: PlanRequest['plugins']): OperationIndex {
  const ids = new Set<string>();
  const index = new Map<string, IndexedOperation>();
  const metricOwners = new Map<string, string>();
  for (const plugin of plugins) {
    claimId(ids, plugin);
    const products = manifestProducts(plugin);
    checkSettings(plugin);
    claimMetrics(metricOwners, plugin.id, products);
    plugin.operations.forEach(operation => indexOperation(index, plugin, operation, products));
  }
  return index;
}

function claimId(ids: Set<string>, { api, id }: Plugin): void {
  if (api !== pluginApi) throw new Error(`Unsupported plugin API for ${id}: ${api}`);
  if (ids.has(id) || !id || id.includes('/')) throw new Error(`Invalid or duplicate plugin ID: ${id}`);
  ids.add(id);
}

function checkSettings({ id, settings, config }: Plugin): void {
  if (settings === undefined) return;
  if (!isJsonValue(settings)) throw new Error(`Plugin ${id} options must be JSON data`);
  if (config !== undefined && !new Ajv2020().validate(config, settings)) throw new Error(`Plugin ${id} options do not match optionsSchema`);
}

function claimMetrics(owners: Map<string, string>, plugin: string, products: ReadonlyMap<string, ProductDeclaration>): void {
  for (const metric of [...products.values()].flatMap(declaration => declaration.metrics ?? [])) {
    const owner = owners.get(metric.id);
    if (owner !== undefined) throw new Error(`Duplicate metric ${metric.id} in plugins ${owner} and ${plugin}`);
    owners.set(metric.id, plugin);
  }
}

function indexOperation(index: Map<string, IndexedOperation>, plugin: Plugin, operation: Operation,
  products: ReadonlyMap<string, ProductDeclaration>): void {
  const key = `${plugin.id}/${operation.id}`;
  if (index.has(key) || !operation.id || operation.id.includes('/')) throw new Error(`Invalid or duplicate operation: ${key}`);
  if (!operationScopes.has(operation.scope)) throw new Error(`Invalid operation scope: ${key}`);
  const declaration = products.get(operation.output.id);
  if (!declaration) throw new Error(`Undeclared output for ${key}: ${operation.output.id}`);
  index.set(key, { operation, declaration,
    ...(declaration.persistence === 'cache' ? { cacheIdentity: cacheIdentity(plugin, operation, declaration) } : {}) });
}

function cacheIdentity(plugin: Plugin, operation: Operation, declaration: ProductDeclaration): string {
  return JSON.stringify([
    plugin.api, plugin.version, Object.entries(plugin.tools ?? {}).sort(), plugin.settings, operation.scope, operation.implementation,
    declaration.contract, declaration.schema,
  ]);
}

function candidatesFor(contract: string, inputs: ReadonlyMap<string, string>, index: OperationIndex): InputBinding[] {
  const external = [...inputs].filter(([, id]) => id === contract).map(([name]): InputBinding => ({ external: name }));
  const produced = [...index].filter(([, { operation }]) => operation.output.id === contract)
    .map(([key]): InputBinding => ({ operation: key }));
  return [...external, ...produced];
}
