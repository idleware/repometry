import { dev, npmGroups, optional, peer } from './js-package.js';
import type { KindEdge } from './js-package.js';
import { configuredMirror, registryHost } from './public-registry.js';
import { identify, isMember, readRoots } from './bun-ids.js';
import type { Root } from './bun-ids.js';
import { readBunLock } from './bun-lock.js';
import type { BunDeclarations, BunEntry } from './bun-lock.js';
import type { LockEdge, LockFormat, LockGraph, LockInput, LockPackage, Loss } from '../model.js';

export const bun: LockFormat = { id: 'bun', ecosystem: 'npm', files: ['bun.lock'],
  edges: true, direct: true, licenses: false, integrity: true };

/** Resolve a dependency as bun installs it: from the nested install path outwards to the top level. */
class Installed {
  private readonly children = new Map<string, Map<string, BunEntry>>();

  constructor(entries: readonly BunEntry[]) {
    for (const entry of entries) {
      const parent = entry.segments.slice(0, -1).join('/');
      const level = this.children.get(parent) ?? new Map<string, BunEntry>();
      level.set(entry.segments.at(-1)!, entry);
      this.children.set(parent, level);
    }
  }

  resolve(scopes: readonly string[], name: string): BunEntry | undefined {
    for (const scope of scopes) {
      const found = this.children.get(scope)?.get(name);
      if (found) return found;
    }
    return undefined;
  }
}

function scopesOf(segments: readonly string[]): string[] {
  return segments.map((_, index) => segments.slice(0, segments.length - index).join('/')).concat('');
}

function declared(block: BunDeclarations, workspace: boolean): [string, number][] {
  return [
    ...block.dependencies.map((name): [string, number] => [name, 0]),
    ...workspace ? block.devDependencies.map((name): [string, number] => [name, dev]) : [],
    ...block.optionalDependencies.map((name): [string, number] => [name, optional]),
    ...block.peerDependencies.map((name): [string, number] => [name, peer | (block.optionalPeers.has(name) ? optional : 0)]),
  ];
}

interface Graph {
  readonly adjacency: Map<string, KindEdge[]>;
  readonly direct: Set<string>;
  readonly unresolved: boolean;
}

function link(entries: readonly BunEntry[], roots: readonly Root[], ids: ReadonlyMap<string, string>): Graph {
  const installed = new Installed(entries);
  const rootByPath = new Map(roots.map(root => [root.workspace.path, root]));
  const target = (entry: BunEntry): string | undefined => entry.kind === 'workspace'
    ? rootByPath.get(entry.resolution.slice('workspace:'.length))?.node
    : entry.kind === 'root' ? rootByPath.get('')?.node : ids.get(entry.key);
  const graph = { adjacency: new Map<string, KindEdge[]>(), direct: new Set<string>(), unresolved: false };
  const declare = (from: string, scopes: readonly string[], block: BunDeclarations, workspace: boolean): void => {
    const edges = graph.adjacency.get(from) ?? [];
    for (const [name, kind] of declared(block, workspace)) {
      const found = installed.resolve(scopes, name);
      const to = found && target(found);
      if (to === undefined) {
        // Missing optional and peer dependencies are platform or install choices, not gaps in the lockfile.
        graph.unresolved ||= !(kind & (optional | peer));
        continue;
      }
      edges.push({ to, kind });
      if (workspace) graph.direct.add(to);
    }
    graph.adjacency.set(from, edges);
  };
  for (const root of roots) declare(root.node, root.key === undefined ? [''] : [root.key, ''], root.workspace, true);
  for (const entry of entries) {
    if (!isMember(entry)) declare(ids.get(entry.key)!, scopesOf(entry.segments), entry, false);
  }
  return graph;
}

function registryFlags({ kind, registry }: BunEntry, input: LockInput): Pick<LockPackage, 'publicRegistry' | 'mirrorRegistry'> {
  const npmjs = input.detectPublicRegistry && kind === 'registry' && registryHost(registry, 'registry.npmjs.org');
  const mirror = (kind === 'registry' || kind === 'url') && configuredMirror(registry, input.registryMirrors?.npm);
  return { ...(npmjs ? { publicRegistry: true as const } : {}), ...(mirror ? { mirrorRegistry: true as const } : {}) };
}

function packagesOf(entries: readonly BunEntry[], roots: readonly Root[], ids: ReadonlyMap<string, string>, graph: Graph,
  input: LockInput): LockPackage[] {
  const { direct } = graph;
  const packages = roots.flatMap(({ id, name, workspace: { line, endLine, version } }): LockPackage[] => id === undefined ? []
    : [{ id, name: name!, ...(version === undefined ? {} : { version }), source: 'path', groups: [], direct: direct.has(id), line, endLine }]);
  const groups = npmGroups(roots.map(root => root.node), graph.adjacency);
  const listed = new Set<string>();
  for (const entry of entries) {
    const { name, kind, resolution, integrity, line, endLine } = entry;
    const id = ids.get(entry.key);
    if (kind === 'workspace' || kind === 'root' || id === undefined || listed.has(id)) continue;
    listed.add(id);
    packages.push({ id, name, ...(kind === 'registry' ? { version: resolution } : {}), source: kind,
      ...registryFlags(entry, input), ...(integrity === undefined ? {} : { integrity }), groups: groups(id) ?? [],
      direct: direct.has(id), line, endLine });
  }
  return packages;
}

/** Distinct edges between packages, leaving out roots without a package. */
function edgesOf(adjacency: ReadonlyMap<string, readonly KindEdge[]>): LockEdge[] {
  const edges: LockEdge[] = [];
  const seen = new Set<string>();
  for (const [from, targets] of adjacency) {
    if (from.startsWith('\0')) continue;
    for (const { to } of targets) {
      const key = from + '\n' + to;
      if (to.startsWith('\0') || seen.has(key)) continue;
      seen.add(key);
      edges.push({ from, to });
    }
  }
  return edges;
}

export function readBun(input: LockInput): LockGraph {
  const lock = readBunLock(input.text);
  const roots = readRoots(lock.workspaces, lock.entries, input);
  const ids = identify(lock.entries, roots);
  const graph = link(lock.entries, roots, ids);
  const packages = packagesOf(lock.entries, roots, ids, graph, input);
  const losses: Loss[] = [];
  if (graph.unresolved) losses.push('edges');
  if (roots.some(root => root.id === undefined)) losses.push('roots');
  if (packages.length) losses.push('licenses');
  return { format: 'bun', ecosystem: 'npm', packages, edges: edgesOf(graph.adjacency),
    roots: roots.flatMap(root => root.id === undefined ? [] : [root.id]), losses };
}
