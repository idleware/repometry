import { isRecord, readJson } from '../json.js';
import { dev, npmGroups, npmPurl, optional, peer } from './js-package.js';
import type { KindEdge } from './js-package.js';
import { configuredMirror, registryHost } from './public-registry.js';
import { readBunLock } from './bun-lock.js';
import type { BunDeclarations, BunEntry, BunWorkspace } from './bun-lock.js';
import type { LockEdge, LockFormat, LockGraph, LockInput, LockPackage, Loss } from '../model.js';

export const bun: LockFormat = { id: 'bun', ecosystem: 'npm', files: ['bun.lock'],
  edges: true, direct: true, licenses: false, integrity: true };

interface Root {
  readonly workspace: BunWorkspace;
  /** Graph node: the package URL, or an internal key for a root without a name. */
  readonly node: string;
  readonly id?: string;
  readonly name?: string;
  /** The `packages` key that installs this workspace, which prefixes keys of its own nested dependencies. */
  readonly key?: string;
}

function manifestField(input: LockInput, path: string, field: 'name' | 'version'): string | undefined {
  const folder = input.path.slice(0, input.path.lastIndexOf('/') + 1);
  const file = folder + (path ? path.replace(/\/+$/, '') + '/' : '') + 'package.json';
  if (!input.manifests || !Object.hasOwn(input.manifests, file)) return undefined;
  try {
    const manifest = readJson(input.manifests[file]!);
    const value = isRecord(manifest) ? manifest[field] : undefined;
    return typeof value === 'string' && value ? value : undefined;
  } catch {
    return undefined;
  }
}

function readRoots(workspaces: readonly BunWorkspace[], entries: readonly BunEntry[], input: LockInput): Root[] {
  const members = new Map<string, BunEntry>();
  for (const entry of entries) {
    if (entry.kind === 'workspace' && entry.segments.length === 1) members.set(entry.resolution.slice('workspace:'.length), entry);
  }
  // A workspace that shares its name and version with an installed registry package keeps the plain URL for that one.
  const taken = new Set(entries.flatMap(entry => entry.kind === 'registry' && entry.registry === undefined
    ? [npmPurl(entry.name, entry.resolution)] : []));
  return workspaces.map((workspace, index): Root => {
    const member = members.get(workspace.path);
    const name = workspace.name ?? member?.name ?? manifestField(input, workspace.path, 'name');
    const version = workspace.version ?? manifestField(input, workspace.path, 'version');
    const key = workspace.path === '' ? undefined : member?.key ?? name;
    if (name === undefined) return { workspace, node: '\0root:' + index, ...(key === undefined ? {} : { key }) };
    const plain = npmPurl(name, version);
    const id = taken.has(plain) ? npmPurl(name, version, [['path', workspace.path || '.']]) : plain;
    if (taken.has(id)) throw new Error('Duplicate bun workspace identity');
    taken.add(id);
    return { workspace, node: id, id, name, ...(key === undefined ? {} : { key }) };
  });
}

function qualifier(entry: BunEntry): [string, string] {
  if (entry.kind === 'git') return ['vcs_url', entry.resolution];
  if (entry.kind === 'url') return ['download_url', entry.resolution];
  // Only a registry tarball with its own URL reaches here: one from the default registry keeps the plain package URL.
  if (entry.kind === 'registry') return ['download_url', entry.registry!];
  return [entry.kind === 'path' ? 'path' : 'resolution', entry.resolution];
}

/** Package URLs per distinct resolution; entries that only differ in install path share one package. */
function identify(entries: readonly BunEntry[], roots: readonly Root[]): Map<string, string> {
  const identity = (entry: BunEntry): string => JSON.stringify([entry.name, entry.resolution, entry.registry ?? '']);
  const taken = new Set(roots.flatMap(root => root.id === undefined ? [] : [root.id]));
  const bases = new Map<string, Set<string>>();
  const sample = new Map<string, BunEntry>();
  for (const entry of entries) {
    if (entry.kind === 'workspace' || entry.kind === 'root') continue;
    const key = identity(entry);
    if (sample.has(key)) continue;
    sample.set(key, entry);
    const base = npmPurl(entry.name, entry.kind === 'registry' ? entry.resolution : undefined);
    bases.set(base, (bases.get(base) ?? new Set()).add(key));
  }
  const ids = new Map<string, string>();
  for (const [base, keys] of bases) {
    const clash = keys.size > 1 || taken.has(base);
    for (const key of keys) {
      const entry = sample.get(key)!;
      const plain = entry.kind === 'registry' && entry.registry === undefined;
      const id = !clash || plain ? base
        : npmPurl(entry.name, entry.kind === 'registry' ? entry.resolution : undefined, [qualifier(entry)]);
      if (taken.has(id)) throw new Error('Duplicate bun package identity');
      taken.add(id);
      ids.set(key, id);
    }
  }
  for (const entry of entries) {
    if (entry.kind !== 'workspace' && entry.kind !== 'root') ids.set(entry.key, ids.get(identity(entry))!);
  }
  return ids;
}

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

export function readBun(input: LockInput): LockGraph {
  const lock = readBunLock(input.text);
  const roots = readRoots(lock.workspaces, lock.entries, input);
  const ids = identify(lock.entries, roots);
  const installed = new Installed(lock.entries);
  const rootByPath = new Map(roots.map(root => [root.workspace.path, root]));
  const target = (entry: BunEntry): string | undefined => entry.kind === 'workspace'
    ? rootByPath.get(entry.resolution.slice('workspace:'.length))?.node
    : entry.kind === 'root' ? rootByPath.get('')?.node : ids.get(entry.key);
  const adjacency = new Map<string, KindEdge[]>();
  const direct = new Set<string>();
  let unresolved = false;
  const link = (from: string, scopes: readonly string[], block: BunDeclarations, workspace: boolean): void => {
    const edges = adjacency.get(from) ?? [];
    for (const [name, kind] of declared(block, workspace)) {
      const found = installed.resolve(scopes, name);
      const to = found === undefined ? undefined : target(found);
      if (to === undefined) {
        // Missing optional and peer dependencies are platform or install choices, not gaps in the lockfile.
        if (!(kind & (optional | peer))) unresolved = true;
        continue;
      }
      edges.push({ to, kind });
      if (workspace) direct.add(to);
    }
    adjacency.set(from, edges);
  };
  for (const root of roots) link(root.node, root.key === undefined ? [''] : [root.key, ''], root.workspace, true);
  for (const entry of lock.entries) {
    if (entry.kind !== 'workspace' && entry.kind !== 'root') link(ids.get(entry.key)!, scopesOf(entry.segments), entry, false);
  }
  const groups = npmGroups(roots.map(root => root.node), adjacency);
  const packages: LockPackage[] = [];
  for (const root of roots) {
    if (root.id === undefined) continue;
    const { line, endLine, version } = root.workspace;
    packages.push({ id: root.id, name: root.name!, ...(version === undefined ? {} : { version }), source: 'path',
      groups: [], direct: direct.has(root.id), line, endLine });
  }
  const listed = new Set<string>();
  for (const entry of lock.entries) {
    const { name, kind, resolution, registry, integrity, line, endLine } = entry;
    const id = ids.get(entry.key);
    if (kind === 'workspace' || kind === 'root' || id === undefined || listed.has(id)) continue;
    listed.add(id);
    packages.push({ id, name, ...(kind === 'registry' ? { version: resolution } : {}), source: kind,
      ...(input.detectPublicRegistry && kind === 'registry' && registryHost(registry, 'registry.npmjs.org') ? { publicRegistry: true as const } : {}),
      ...((kind === 'registry' || kind === 'url') && configuredMirror(registry, input.registryMirrors?.npm) ? { mirrorRegistry: true as const } : {}),
      ...(integrity === undefined ? {} : { integrity }), groups: groups(id) ?? [], direct: direct.has(id), line, endLine });
  }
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
  const losses: Loss[] = [];
  if (unresolved) losses.push('edges');
  if (roots.some(root => root.id === undefined)) losses.push('roots');
  if (packages.length) losses.push('licenses');
  return { format: 'bun', ecosystem: 'npm', packages, edges, roots: roots.flatMap(root => root.id === undefined ? [] : [root.id]), losses };
}
