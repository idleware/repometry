import { posix } from 'node:path';
import { isRecord } from '../json.js';
import type { LockEdge } from '../model.js';

export type NpmEntry = Readonly<Record<string, unknown>>;

export function npmPackageName(path: string): string | undefined {
  const location = '/' + path;
  const marker = '/node_modules/';
  const index = location.lastIndexOf(marker);
  return index < 0 ? undefined : location.slice(index + marker.length) || undefined;
}

interface Directory {
  readonly prefix: string;
  parent?: Directory;
  readonly installed: Map<string, string>;
}

function directoryFor(directories: Map<string, Directory>, path: string): Directory {
  const existing = directories.get(path);
  if (existing) return existing;
  const directory: Directory = { prefix: path ? path + '/' : '', installed: new Map() };
  directories.set(path, directory);
  return directory;
}

function names(value: unknown): readonly string[] {
  return isRecord(value) ? Object.keys(value) : [];
}

function declarations(entry: NpmEntry, root: boolean, version: 1 | 2 | 3) {
  const required = new Set([...names(version === 1 && !root ? entry.requires : entry.dependencies),
    ...(root ? names(entry.devDependencies) : [])]);
  const optional = new Set(names(entry.optionalDependencies));
  return { required, optional, all: new Set([...required, ...optional, ...names(entry.peerDependencies)]) };
}

function installedScopes(entries: ReadonlyMap<string, NpmEntry>): ReadonlyMap<string, Directory> {
  const directories = new Map<string, Directory>();
  for (const path of entries.keys()) {
    directoryFor(directories, path);
    const name = npmPackageName(path);
    if (!name) continue;
    const scope = path.slice(0, -('node_modules/'.length + name.length)).replace(/\/$/, '');
    if (scope === 'node_modules' || scope.endsWith('/node_modules')) continue;
    directoryFor(directories, scope).installed.set(name, path);
  }
  // Visit paths in prefix order. Intermediate folders without packages cannot affect resolution.
  const ordered = [...directories.values()].sort((a, b) => a.prefix < b.prefix ? -1 : 1);
  const ancestors: Directory[] = [];
  for (const folder of ordered) {
    while (ancestors.length && !folder.prefix.startsWith(ancestors.at(-1)!.prefix)) ancestors.pop();
    const parent = ancestors.at(-1);
    if (parent) folder.parent = parent;
    ancestors.push(folder);
  }
  return directories;
}

function installedId(scope: Directory, name: string, entries: ReadonlyMap<string, NpmEntry>,
  ids: ReadonlyMap<string, string>): string | undefined {
  for (let folder: Directory | undefined = scope; folder; folder = folder.parent) {
    const path = folder.installed.get(name);
    if (path === undefined) continue;
    const entry = entries.get(path)!;
    if (entry.link !== true) return ids.get(path);
    // npm stores link targets relative to the lockfile. Only targets in that lockfile are read.
    return typeof entry.resolved === 'string'
      ? ids.get(posix.normalize(entry.resolved.replace(/^file:/, ''))) : undefined;
  }
  return undefined;
}

export function npmEdges(entries: ReadonlyMap<string, NpmEntry>, ids: ReadonlyMap<string, string>, version: 1 | 2 | 3) {
  const directories = installedScopes(entries);
  const roots: string[] = [];
  const direct = new Set<string>();
  const edges: LockEdge[] = [];
  let missingRequired = false;
  for (const [path, from] of ids) {
    const root = npmPackageName(path) === undefined;
    if (root) roots.push(from);
    const { required, optional, all } = declarations(entries.get(path)!, root, version);
    const targets = new Set<string>();
    for (const name of all) {
      const target = installedId(directories.get(path)!, name, entries, ids);
      if (target !== undefined) targets.add(target);
      else if (required.has(name) && !optional.has(name)) missingRequired = true;
    }
    for (const to of targets) {
      edges.push({ from, to });
      if (root) direct.add(to);
    }
  }
  return { roots, direct, edges, missingRequired };
}
