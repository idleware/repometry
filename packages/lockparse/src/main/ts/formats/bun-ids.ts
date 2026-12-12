import { isRecord, readJson } from '../json.js';
import { npmPurl } from './js-package.js';
import type { BunEntry, BunWorkspace } from './bun-lock.js';
import type { LockInput } from '../model.js';

export interface Root {
  readonly workspace: BunWorkspace;
  /** Graph node: the package URL, or an internal key for a root without a name. */
  readonly node: string;
  readonly id?: string;
  readonly name?: string;
  /** The `packages` key that installs this workspace, which prefixes keys of its own nested dependencies. */
  readonly key?: string;
}

/** Whether an entry stands for a workspace of the project rather than an installed package. */
export function isMember(entry: BunEntry): boolean {
  return entry.kind === 'workspace' || entry.kind === 'root';
}

function registryVersion(entry: BunEntry): string | undefined {
  return entry.kind === 'registry' ? entry.resolution : undefined;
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

function claim(taken: Set<string>, id: string, what: string): string {
  if (taken.has(id)) throw new Error(`Duplicate bun ${what} identity`);
  taken.add(id);
  return id;
}

export function readRoots(workspaces: readonly BunWorkspace[], entries: readonly BunEntry[], input: LockInput): Root[] {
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
    const keyed = key === undefined ? {} : { key };
    if (name === undefined) return { workspace, node: '\0root:' + index, ...keyed };
    const plain = npmPurl(name, version);
    const id = claim(taken, taken.has(plain) ? npmPurl(name, version, [['path', workspace.path || '.']]) : plain, 'workspace');
    return { workspace, node: id, id, name, ...keyed };
  });
}

function qualifier(entry: BunEntry): [string, string] {
  if (entry.kind === 'git') return ['vcs_url', entry.resolution];
  if (entry.kind === 'url') return ['download_url', entry.resolution];
  // Only a registry tarball with its own URL reaches here: one from the default registry keeps the plain package URL.
  if (entry.kind === 'registry') return ['download_url', entry.registry!];
  return [entry.kind === 'path' ? 'path' : 'resolution', entry.resolution];
}

/** A clashing entry gets a qualified package URL, unless it comes from the default registry. */
function packageId(entry: BunEntry, base: string, clash: boolean): string {
  const plain = entry.kind === 'registry' && entry.registry === undefined;
  return clash && !plain ? npmPurl(entry.name, registryVersion(entry), [qualifier(entry)]) : base;
}

const identity = (entry: BunEntry): string => JSON.stringify([entry.name, entry.resolution, entry.registry ?? '']);

/** Package URLs per distinct resolution; entries that only differ in install path share one package. */
export function identify(entries: readonly BunEntry[], roots: readonly Root[]): Map<string, string> {
  const taken = new Set(roots.flatMap(root => root.id === undefined ? [] : [root.id]));
  const samples = new Map<string, BunEntry>();
  const bases = new Map<string, Set<string>>();
  for (const entry of entries) {
    const key = isMember(entry) ? undefined : identity(entry);
    if (key === undefined || samples.has(key)) continue;
    samples.set(key, entry);
    const base = npmPurl(entry.name, registryVersion(entry));
    bases.set(base, (bases.get(base) ?? new Set()).add(key));
  }
  const ids = new Map<string, string>();
  for (const [base, keys] of bases) {
    const clash = keys.size > 1 || taken.has(base);
    for (const key of keys) ids.set(key, claim(taken, packageId(samples.get(key)!, base, clash), 'package'));
  }
  for (const entry of entries) {
    if (!isMember(entry)) ids.set(entry.key, ids.get(identity(entry))!);
  }
  return ids;
}
