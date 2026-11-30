import { posix } from 'node:path';
import { isRecord } from '@repometry/core/internal/engine/plugin.js';
import type { DependencyGraph } from '@repometry/core/internal/model/dependency-inventory.js';

type Entry = Readonly<Record<string, unknown>>;

export function npmPackageName(path: string): string | undefined {
  const segment = '/node_modules/';
  const location = '/' + path;
  const marker = location.lastIndexOf(segment);
  return marker === -1 ? undefined : location.slice(marker + segment.length) || undefined;
}

function names(declarations: unknown): string[] {
  return isRecord(declarations) ? Object.keys(declarations) : [];
}

function moduleDirectories(path: string): string[] {
  const directories: string[] = [];
  for (let scope = path; scope; scope = scope.slice(0, Math.max(0, scope.lastIndexOf('/')))) {
    if (scope !== 'node_modules' && !scope.endsWith('/node_modules')) directories.push(scope + '/node_modules/');
  }
  return [...directories, 'node_modules/'];
}

function resolvePackage(entries: ReadonlyMap<string, Entry>, ids: ReadonlyMap<string, string>,
  directories: readonly string[], name: string): string | undefined {
  for (const directory of directories) {
    const path = directory + name;
    const entry = entries.get(path);
    if (entry === undefined) continue;
    if (entry.link !== true) return ids.get(path);
    const target = entry.resolved;
    return typeof target === 'string' ? ids.get(posix.normalize(target.replace(/^file:/, ''))) : undefined;
  }
  return undefined;
}

export function npmLockGraph(entries: ReadonlyMap<string, Entry>, version: 2 | 3) {
  // Ordinals keep package identities separate across installations without storing resolution paths in the asset.
  const ids = new Map<string, string>();
  for (const [path, entry] of entries) if (entry.link !== true) ids.set(path, ids.size.toString(36));

  const roots: string[] = [];
  const edges: DependencyGraph['edges'][number][] = [];
  const direct = new Set<string>();
  let missingRequired = false;
  for (const [path, from] of ids) {
    const entry = entries.get(path)!;
    const root = npmPackageName(path) === undefined;
    if (root) roots.push(from);
    const required = new Set([...names(entry.dependencies), ...(root ? names(entry.devDependencies) : [])]);
    const optional = new Set(names(entry.optionalDependencies));
    const declared = new Set([...required, ...optional, ...names(entry.peerDependencies)]);
    if (!declared.size) continue;

    const directories = moduleDirectories(path);
    const targets = new Set<string>();
    for (const name of declared) {
      const target = resolvePackage(entries, ids, directories, name);
      if (target !== undefined) targets.add(target);
      else if (required.has(name) && !optional.has(name)) missingRequired = true;
    }
    for (const to of targets) {
      edges.push({ from, to });
      if (root) direct.add(to);
    }
  }
  const lockfile: DependencyGraph = { format: 'npm-' + version, ecosystem: 'npm', roots, edges,
    losses: missingRequired ? ['edges'] : [] };
  return { ids, direct, lockfile };
}
