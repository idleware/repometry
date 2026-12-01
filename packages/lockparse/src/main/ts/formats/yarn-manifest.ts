import { isRecord, readJson } from '../json.js';
import type { LockInput } from '../model.js';
import type { EdgeKind } from './yarn-graph.js';

export interface Manifest {
  readonly name?: string;
  readonly version?: string;
  readonly dependencies: ReadonlyMap<string, string>;
  readonly devDependencies: ReadonlyMap<string, string>;
  readonly optionalDependencies: ReadonlyMap<string, string>;
  readonly resolutions: ReadonlyMap<string, string>;
  readonly workspaces: readonly string[];
}

function dependencyMap(value: unknown): ReadonlyMap<string, string> {
  if (!isRecord(value)) return new Map();
  return new Map(Object.entries(value).filter((pair): pair is [string, string] => typeof pair[1] === 'string'));
}

function stringList(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function readManifest(text: string): Manifest | undefined {
  let value: unknown;
  try {
    value = readJson(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  const { name, version, workspaces } = value;
  return {
    ...(typeof name === 'string' && name !== '' ? { name } : {}),
    ...(typeof version === 'string' && version !== '' ? { version } : {}),
    dependencies: dependencyMap(value.dependencies),
    devDependencies: dependencyMap(value.devDependencies),
    optionalDependencies: dependencyMap(value.optionalDependencies),
    resolutions: dependencyMap(value.resolutions),
    workspaces: isRecord(workspaces) ? stringList(workspaces.packages) : stringList(workspaces),
  };
}

/** The folder of the lockfile, with a trailing slash unless it is the repository root. */
export function lockFolder({ path }: LockInput): string {
  return path.slice(0, path.lastIndexOf('/') + 1);
}

/** Normalize a workspace path relative to the lockfile folder; `''` is the folder itself. */
export function relativeFolder(path: string): string | undefined {
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') return undefined;
    parts.push(part);
  }
  return parts.join('/');
}

export function manifestAt(input: LockInput, folder: string): Manifest | undefined {
  const filename = lockFolder(input) + (folder === '' ? '' : folder + '/') + 'package.json';
  const { manifests } = input;
  return manifests && Object.hasOwn(manifests, filename) ? readManifest(manifests[filename]!) : undefined;
}

/** Folders below the lockfile that hold a companion manifest. */
export function manifestFolders(input: LockInput): readonly string[] {
  const folder = lockFolder(input);
  const suffix = '/package.json';
  return Object.keys(input.manifests ?? {})
    .filter(path => path.startsWith(folder) && path.endsWith(suffix) && path.length > folder.length + suffix.length)
    .map(path => path.slice(folder.length, -suffix.length))
    .sort();
}

/** How a workspace declares a dependency, following npm: optional over production over dev. */
export function declaredKind(manifest: Manifest, name: string): EdgeKind | undefined {
  if (manifest.optionalDependencies.has(name)) return 'optional';
  if (manifest.dependencies.has(name)) return 'prod';
  if (manifest.devDependencies.has(name)) return 'dev';
  return undefined;
}

function matchSegment(pattern: string, text: string): boolean {
  let p = 0;
  let t = 0;
  let star = -1;
  let resume = 0;
  while (t < text.length) {
    if (p < pattern.length && (pattern[p] === '?' || pattern[p] === text[t])) {
      p++;
      t++;
    } else if (p < pattern.length && pattern[p] === '*') {
      star = p++;
      resume = t;
    } else if (star >= 0) {
      p = star + 1;
      t = ++resume;
    } else {
      return false;
    }
  }
  while (pattern[p] === '*') p++;
  return p === pattern.length;
}

function matchPath(pattern: readonly string[], path: readonly string[]): boolean {
  const memo = new Map<number, boolean>();
  const visit = (p: number, s: number): boolean => {
    const key = p * (path.length + 1) + s;
    const known = memo.get(key);
    if (known !== undefined) return known;
    let result: boolean;
    if (p === pattern.length) result = s === path.length;
    else if (pattern[p] === '**') result = visit(p + 1, s) || (s < path.length && visit(p, s + 1));
    else result = s < path.length && matchSegment(pattern[p]!, path[s]!) && visit(p + 1, s + 1);
    memo.set(key, result);
    return result;
  };
  return visit(0, 0);
}

/** Match a folder against package.json `workspaces` globs, honouring `!` exclusions. */
export function isWorkspace(patterns: readonly string[], folder: string): boolean {
  const path = folder.split('/');
  let included = false;
  for (const raw of patterns.slice(0, 1024)) {
    const negated = raw.startsWith('!');
    const pattern = relativeFolder(negated ? raw.slice(1) : raw);
    if (pattern === undefined || pattern === '' || pattern.length > 1024) continue;
    if (matchPath(pattern.split('/'), path)) included = !negated;
  }
  return included;
}
