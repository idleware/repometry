import { isRecord } from '../json.js';
import { pointer } from '../json-spans.js';
import { binaryField, coordinate, recipe } from './conan-reference.js';
import type { LockEdge, LockPackage, Loss } from '../model.js';

export type Coordinate = ReturnType<typeof coordinate>;
export type Fields = Record<string, unknown>;
export interface Pin {
  readonly coordinate: Coordinate;
  readonly at: string;
  readonly source: LockPackage['source'];
  readonly direct: LockPackage['direct'];
  readonly groups: readonly string[];
}

export function list(value: unknown): readonly unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('Invalid Conan lock list');
  return value;
}

export function pinsFor(entry: unknown): readonly Coordinate[] {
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

export function flatGraph(refs: Fields) {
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

export function legacyGraph(refs: Fields) {
  if (!isRecord(refs.graph_lock) || !isRecord(refs.graph_lock.nodes)) throw new Error('Missing Conan graph nodes');
  const graph = refs.graph_lock;
  const rawNodes = graph.nodes as Fields;
  const nodes = new Map(Object.entries(rawNodes).map(([key, node]) => [key, readNode(key, node, graph.revisions_enabled === true)]));
  const root = outerConsumer(nodes);
  const rootId = root?.coordinate?.id;
  const directTargets = new Set(root?.targets);
  const pins: Pin[] = [];
  const edges: LockEdge[] = [];
  let incomplete = false;
  for (const node of nodes.values()) {
    addPins(pins, node, root, directTargets);
    const missing = linkNode(edges, nodes, node);
    // The legacy writer stores transitive Python requirements together, without their immediate edges.
    incomplete ||= node.python.length > 0 || missing;
  }
  const losses: Loss[] = [];
  if (incomplete) losses.push('edges');
  if (rootId === undefined) losses.push('roots');
  if (root === undefined || pins.some(pin => pin.direct === 'unknown')) losses.push('direct');
  if (pins.some(pin => pin.groups.length === 0)) losses.push('groups');
  return { pins, edges, roots: rootId === undefined ? [] : [rootId], losses };
}

function outerConsumer(nodes: ReadonlyMap<string, Node>): Node | undefined {
  const allTargets = new Set([...nodes.values()].flatMap(row => row.targets));
  const candidates = [...nodes.values()].filter(row => !allTargets.has(row.key));
  // A virtual outer consumer is omitted by Conan. A recorded path identifies an actual local consumer.
  return candidates.length === 1 && candidates[0]!.path ? candidates[0] : undefined;
}

function addPins(pins: Pin[], node: Node, root: Node | undefined, directTargets: ReadonlySet<string>): void {
  const path = ['graph_lock', 'nodes', node.key];
  if (node.coordinate !== undefined && node !== root) {
    pins.push({ coordinate: node.coordinate, at: pointer(path), source: node.path ? 'path' : 'unknown',
      direct: root === undefined ? 'unknown' : directTargets.has(node.key), groups: node.context ? [node.context] : [] });
  }
  node.python.forEach((coordinate, index) => {
    pins.push({ coordinate, at: pointer([...path, 'python_requires', index]), source: 'unknown',
      direct: 'unknown', groups: ['python_requires'] });
  });
}

/** Add the edges of a node; true when the node or a target has no coordinate. */
function linkNode(edges: LockEdge[], nodes: ReadonlyMap<string, Node>, node: Node): boolean {
  const id = node.coordinate?.id;
  let missing = false;
  for (const target of node.targets) {
    const to = nodes.get(target)?.coordinate?.id;
    if (id === undefined || to === undefined) missing = true;
    else if (id !== to) edges.push({ from: id, to });
  }
  return missing;
}
