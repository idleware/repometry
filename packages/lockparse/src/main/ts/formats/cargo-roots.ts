import { readCargoManifest } from './cargo-manifest.js';
import type { CargoManifest } from './cargo-manifest.js';
import type { LockEdge, LockInput, LockPackage } from '../model.js';

type LockedPackage = Omit<LockPackage, 'direct' | 'groups'>;
type Dependency = CargoManifest['dependencies'][number];

interface Root {
  readonly id: string;
  readonly manifest?: CargoManifest;
}

interface Evidence {
  readonly roots: readonly string[];
  readonly completeRoots: boolean;
  readonly direct: ReadonlySet<string>;
  readonly groups: ReadonlyMap<string, ReadonlySet<string>>;
}

export function cargoEvidence({ path, manifests }: LockInput, packages: readonly LockedPackage[],
  edges: readonly LockEdge[], legacyRoot?: string): Evidence {
  const folder = path.slice(0, path.lastIndexOf('/') + 1);
  const workspace = optionalManifest(manifests, folder + 'Cargo.toml');
  const { roots, missing } = identifyRoots(packages, legacyRoot, workspace, manifests, folder);
  const ids = new Set(roots.map(({ id }) => id));
  const byId = new Map(packages.map(row => [row.id, row]));
  const dependencies = new Map<string, LockedPackage[]>();
  const direct = new Set<string>();
  for (const { from, to } of edges) {
    if (!ids.has(from)) continue;
    direct.add(to);
    const row = byId.get(to);
    if (row !== undefined) {
      const targets = dependencies.get(from) ?? [];
      targets.push(row);
      dependencies.set(from, targets);
    }
  }
  const completeRoots = roots.length > 0 && !missing && (!workspace?.workspace
    || packages.every(row => row.source !== 'path' || ids.has(row.id)));
  return { roots: [...ids], completeRoots, direct, groups: collectGroups(roots, dependencies) };
}

function identifyRoots(packages: readonly LockedPackage[], legacyRoot: string | undefined, workspace: CargoManifest | undefined,
  manifests: LockInput['manifests'], folder: string): { roots: Root[]; missing: boolean } {
  const rootPackage = matchingRoot(packages, workspace);
  const roots: Root[] = [];
  if (legacyRoot !== undefined) roots.push({ id: legacyRoot, manifest: rootPackage === legacyRoot ? workspace : undefined });
  else if (rootPackage !== undefined) roots.push({ id: rootPackage, manifest: workspace });
  if (!workspace?.workspace) return { roots, missing: false };
  const missing = addMembers(roots, packages, workspace, manifests, folder);
  return { roots, missing: (workspace.name !== undefined && rootPackage === undefined) || missing };
}

/** Add the explicitly named workspace members to the roots; true when one of them is not identified. */
function addMembers(roots: Root[], packages: readonly LockedPackage[], workspace: CargoManifest, manifests: LockInput['manifests'],
  folder: string): boolean {
  let missing = false;
  const excluded = new Set(workspace.exclude.map(memberPath));
  for (const member of workspace.members) {
    if (member === '.') continue;
    const name = memberPath(member);
    if (name === undefined || excluded.has(undefined)) {
      missing = true;
      continue;
    }
    if (excluded.has(name)) continue;
    const manifest = optionalManifest(manifests, folder + name + '/Cargo.toml', workspace);
    const id = matchingRoot(packages, manifest);
    if (id === undefined) missing = true;
    else roots.push({ id, manifest });
  }
  return missing;
}

/** Read only explicitly named workspace companions. Globs can leave root provenance incomplete. */
function memberPath(path: string): string | undefined {
  const parts = path.split('/').filter(part => part !== '' && part !== '.');
  if (path.startsWith('/') || !parts.length || parts.some(part => part === '..' || /[\\*?\[\]]/.test(part))) return undefined;
  return parts.join('/');
}

function optionalManifest(manifests: LockInput['manifests'], filename: string, workspace?: CargoManifest): CargoManifest | undefined {
  if (!manifests || !Object.hasOwn(manifests, filename)) return undefined;
  try {
    return readCargoManifest(manifests[filename]!, workspace);
  } catch {
    // A companion outside the supported manifest syntax cannot prove a root or its categories.
    return undefined;
  }
}

function matchingRoot(packages: readonly LockedPackage[], manifest: CargoManifest | undefined): string | undefined {
  if (!manifest?.name) return undefined;
  const version = manifest.version ?? '0.0.0';
  const rows = packages.filter(row => row.source === 'path' && row.name === manifest.name && row.version === version);
  return rows.length === 1 ? rows[0]!.id : undefined;
}

function collectGroups(roots: readonly Root[], dependencies: ReadonlyMap<string, readonly LockedPackage[]>): ReadonlyMap<string, ReadonlySet<string>> {
  const groups = new Map<string, Set<string>>();
  for (const { id, manifest } of roots) {
    const targets = dependencies.get(id) ?? [];
    const byName = new Map<string, LockedPackage[]>();
    for (const row of targets) {
      const candidates = byName.get(row.name) ?? [];
      candidates.push(row);
      byName.set(row.name, candidates);
    }
    for (const declaration of manifest?.dependencies ?? []) {
      const choices = byName.get(declaration.package)?.filter(row => matchesSource(row, declaration)) ?? [];
      if (choices.length !== 1) continue;
      const target = choices[0]!.id;
      const labels = groups.get(target) ?? new Set<string>();
      labels.add(declaration.group);
      groups.set(target, labels);
    }
  }
  return groups;
}

function matchesSource(row: LockedPackage, { git, path, version }: Dependency): boolean {
  const exact = version?.match(/^=\s*(\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?)$/)?.[1];
  if (exact !== undefined && row.version !== exact) return false;
  if (path !== undefined) return row.source === 'path';
  if (git === undefined) return true;
  if (row.source !== 'git') return false;
  const stored = new URL(row.id).searchParams.get('vcs_url');
  const recorded = stored?.slice('git+'.length).split(/[?#]/, 1)[0];
  return recorded === git;
}
