import { isRecord, readJson } from '../json.js';
import { locateJsonSpans, pointer } from '../json-spans.js';
import { binaryField, coordinate, recipe } from './conan-reference.js';
import type { LockEdge, LockFormat, LockGraph, LockInput, LockPackage, Loss } from '../model.js';

export const conan: LockFormat = { id: 'conan', ecosystem: 'conan', files: ['conan.lock'],
  edges: true, direct: true, licenses: false };

type Coordinate = ReturnType<typeof coordinate>;
type Fields = Record<string, unknown>;
interface Pin {
  readonly coordinate: Coordinate;
  readonly at: string;
  readonly source: LockPackage['source'];
  readonly direct: LockPackage['direct'];
  readonly groups: readonly string[];
}

function list(value: unknown): readonly unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('Invalid Conan lock list');
  return value;
}

function pinsFor(entry: unknown): readonly Coordinate[] {
  if (typeof entry === 'string') return [coordinate(recipe(entry))];
  if (!Array.isArray(entry) || entry.length !== 2 || !isRecord(entry[1])) throw new Error('Invalid Conan recipe pin');
  const reference = recipe(entry[0]);
  const binaries = Object.entries(entry[1]);
  if (!binaries.length) return [coordinate(reference)];
  return binaries.map(([packageId, revision]) => {
    const id = binaryField(packageId);
    if (id === undefined) throw new Error('Missing Conan binary package ID');
    return coordinate(reference, id, binaryField(revision));
  });
}

function flatGraph(refs: Fields) {
  const pins: Pin[] = [];
  for (const group of ['requires', 'build_requires', 'python_requires', 'config_requires']) {
    list(refs[group]).forEach((entry, index) => {
      for (const coordinate of pinsFor(entry)) {
        pins.push({ coordinate, at: pointer([group, index]), source: 'unknown', direct: 'unknown', groups: [group] });
      }
    });
  }
  const losses: Loss[] = ['edges', 'roots', 'direct'];
  if (refs.overrides !== undefined) losses.push('resolution');
  return { pins, edges: [], roots: [], losses };
}

interface Node {
  readonly key: string;
  readonly coordinate?: Coordinate;
  readonly path: boolean;
  readonly context?: string;
  readonly targets: readonly string[];
  readonly python: readonly Coordinate[];
}

function readNode(key: string, raw: unknown, revisions: boolean): Node {
  if (!isRecord(raw) || !/^\d+$/.test(key)) throw new Error('Invalid Conan graph node');
  const targets = [...list(raw.requires), ...list(raw.build_requires)].map(value => {
    if (typeof value === 'string' && /^\d+$/.test(value)) return value;
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
    throw new Error('Invalid Conan graph target');
  });
  const id = raw.ref === undefined ? undefined
    : coordinate(recipe(raw.ref), binaryField(raw.package_id), revisions ? binaryField(raw.prev) : undefined);
  return { key, coordinate: id, path: typeof raw.path === 'string' && raw.path !== '',
    context: typeof raw.context === 'string' && raw.context !== '' ? raw.context : undefined,
    targets, python: list(raw.python_requires).map(value => coordinate(recipe(value))) };
}

function legacyGraph(refs: Fields) {
  if (!isRecord(refs.graph_lock) || !isRecord(refs.graph_lock.nodes)) throw new Error('Missing Conan graph nodes');
  const graph = refs.graph_lock;
  const rawNodes = graph.nodes as Fields;
  const nodes = new Map(Object.entries(rawNodes).map(([key, node]) => [key, readNode(key, node, graph.revisions_enabled === true)]));
  const allTargets = new Set([...nodes.values()].flatMap(row => row.targets));
  const candidates = [...nodes.values()].filter(row => !allTargets.has(row.key));
  // A virtual outer consumer is omitted by Conan. A recorded path identifies an actual local consumer.
  const root = candidates.length === 1 && candidates[0]!.path ? candidates[0] : undefined;
  const rootId = root?.coordinate?.id;
  const directTargets = new Set(root?.targets);
  const pins: Pin[] = [];
  const edges: LockEdge[] = [];
  let incomplete = false;
  for (const node of nodes.values()) {
    const path = ['graph_lock', 'nodes', node.key];
    const id = node.coordinate?.id;
    if (node.coordinate !== undefined && node !== root) {
      pins.push({ coordinate: node.coordinate, at: pointer(path), source: node.path ? 'path' : 'unknown',
        direct: root === undefined ? 'unknown' : directTargets.has(node.key), groups: node.context ? [node.context] : [] });
    }
    node.python.forEach((coordinate, index) => {
      pins.push({ coordinate, at: pointer([...path, 'python_requires', index]), source: 'unknown',
        direct: 'unknown', groups: ['python_requires'] });
    });
    // The legacy writer stores transitive Python requirements together, without their immediate edges.
    incomplete ||= node.python.length > 0;
    for (const target of node.targets) {
      const to = nodes.get(target)?.coordinate?.id;
      if (id === undefined || to === undefined) incomplete = true;
      else if (id !== to) edges.push({ from: id, to });
    }
  }
  const losses: Loss[] = [];
  if (incomplete) losses.push('edges');
  if (rootId === undefined) losses.push('roots');
  if (root === undefined || pins.some(pin => pin.direct === 'unknown')) losses.push('direct');
  if (pins.some(pin => pin.groups.length === 0)) losses.push('groups');
  return { pins, edges, roots: rootId === undefined ? [] : [rootId], losses };
}

function mergePins(pins: readonly Pin[], text: string): readonly LockPackage[] {
  const packages = new Map<string, LockPackage>();
  const spans = locateJsonSpans(text, new Set(pins.map(pin => pin.at)), 5);
  for (const { coordinate, at, groups, direct, source } of pins) {
    const span = spans.get(at);
    if (span === undefined) throw new Error('Missing Conan pin provenance');
    const previous = packages.get(coordinate.id);
    if (!previous) packages.set(coordinate.id, { ...coordinate, ...span, groups, direct, source });
    else packages.set(coordinate.id, { ...previous,
      groups: [...new Set([...previous.groups, ...groups])],
      direct: previous.direct === true || direct === true ? true
        : previous.direct === 'unknown' || direct === 'unknown' ? 'unknown' : false,
      source: previous.source === 'path' ? previous.source : source,
    });
  }
  return [...packages.values()];
}

export function readConan({ text }: LockInput): LockGraph {
  const raw = readJson(text);
  if (!isRecord(raw) || (raw.version !== '0.4' && raw.version !== '0.5')) throw new Error('Unsupported Conan lockfile');
  const { pins, edges, roots, losses } = raw.version === '0.5' ? flatGraph(raw) : legacyGraph(raw);
  const packages = mergePins(pins, text);
  if (packages.length) losses.push('licenses');
  return { format: 'conan', ecosystem: 'conan', packages, edges: [...new Map(edges.map(edge => [
    JSON.stringify([edge.from, edge.to]), edge,
  ])).values()], roots, losses };
}
