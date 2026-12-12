import { yarnRegistryFor } from './yarn-registry.js';
import { readSyml } from './yarn-syml.js';
import type { SymlNode } from './yarn-syml.js';
import { splitDescriptor } from './yarn-graph.js';
import { origin } from './yarn-berry-origin.js';
import type { Entry } from './yarn-graph.js';
import type { LockInput } from '../model.js';

interface Dependency {
  readonly name: string;
  readonly range: string;
  readonly optional: boolean;
}

export interface BerryEntry extends Entry {
  readonly descriptors: readonly string[];
  readonly resolution: string;
  readonly reference: string;
  readonly dependencies: readonly Dependency[];
  readonly workspace?: string;
  /** The locator a patch or virtual package derives from. */
  readonly base?: string;
}

function map(node: SymlNode | undefined, what: string): ReadonlyMap<string, SymlNode> {
  if (node === undefined) return new Map();
  if (typeof node.value === 'string') throw new Error('Invalid Yarn ' + what + ' on line ' + node.line);
  return node.value;
}

function text(node: SymlNode | undefined, what: string): string | undefined {
  if (node === undefined) return undefined;
  if (typeof node.value !== 'string') throw new Error('Invalid Yarn ' + what + ' on line ' + node.line);
  return node.value;
}

function readDependencies(fields: ReadonlyMap<string, SymlNode>): Dependency[] {
  const meta = map(fields.get('dependenciesMeta'), 'dependenciesMeta');
  const optionalNames = new Set<string>();
  for (const [key, node] of meta) {
    if (text(map(node, 'dependenciesMeta').get('optional'), 'dependenciesMeta') !== 'true') continue;
    optionalNames.add(splitDescriptor(key)?.name ?? key);
  }
  const dependencies: Dependency[] = [];
  for (const [field, optional] of [['dependencies', false], ['optionalDependencies', true]] as const) {
    for (const [name, node] of map(fields.get(field), field)) {
      dependencies.push({ name, range: text(node, field)!, optional: optional || optionalNames.has(name) });
    }
  }
  return dependencies;
}

function readEntry(key: string, node: SymlNode): BerryEntry {
  const fields = map(node, 'entry');
  const resolution = text(fields.get('resolution'), 'resolution');
  const locator = resolution === undefined ? undefined : splitDescriptor(resolution);
  if (locator === undefined || locator.range === '') throw new Error('Missing Yarn resolution on line ' + node.line);
  const descriptors = key.split(/ *, */);
  if (descriptors.some(descriptor => splitDescriptor(descriptor) === undefined)) throw new Error('Invalid Yarn entry key on line ' + node.line);
  const version = text(fields.get('version'), 'version');
  const checksum = /^(?:[^/]+\/)?([0-9a-f]{128})$/i.exec(text(fields.get('checksum'), 'checksum') ?? '');
  const { source, qualifiers, base } = origin(locator.name, locator.range);
  return { name: locator.name, ...(version === undefined ? {} : { version }), source, qualifiers,
    identity: resolution!, fallback: ['resolution', locator.range], line: node.line, endLine: node.endLine,
    ...(checksum === null ? {} : { integrity: 'sha512:' + checksum[1]!.toLowerCase() }),
    descriptors, resolution: resolution!, reference: locator.range, dependencies: readDependencies(fields),
    ...(locator.range.startsWith('workspace:') ? { workspace: locator.range.slice(10) } : {}),
    ...(base === undefined ? {} : { base }) };
}

export function readEntries(input: LockInput): BerryEntry[] {
  const document = readSyml(input.text);
  const metadata = map(document.get('__metadata'), '__metadata');
  const version = text(metadata.get('version'), '__metadata version') ?? '';
  if (!/^\d+$/.test(version) || Number(version) < 4 || Number(version) > 10) {
    throw new Error('Unsupported Yarn lockfile version ' + version);
  }
  const registryFor = input.detectPublicRegistry || input.registryMirrors?.npm !== undefined ? yarnRegistryFor(input) : undefined;
  const entries: BerryEntry[] = [];
  for (const [key, node] of document) {
    if (key === '__metadata') continue;
    const entry = readEntry(key, node);
    // An override such as an explicit tarball in the reference is not resolved through the configured registry.
    const origin = entry.version && entry.reference === 'npm:' + entry.version ? registryFor?.(entry.name) : undefined;
    entries.push(origin ? { ...entry, ...origin } : entry);
  }
  return entries;
}
