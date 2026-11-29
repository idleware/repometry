import { pythonName } from './python-package.js';
import type { PythonRequirement } from './python-package.js';
import type { PythonProject } from './python-project.js';
import type { LockEdge, LockGraph, LockPackage, Loss, PackageSource } from '../model.js';

export interface Installed {
  readonly id: string;
  readonly name: string;
  readonly version?: string;
  readonly source: PackageSource;
  readonly sourceReference?: string;
  readonly extras?: readonly string[];
  readonly ranges: Pick<LockPackage, 'line' | 'endLine'>;
  readonly groups?: readonly string[];
  readonly hashes: readonly string[];
  readonly dependencies: readonly PythonRequirement[];
}

type PackageIndex = ReadonlyMap<string, Installed | null>;

function lookupKey(name: string, version?: string, source?: string, extras?: readonly string[]): string {
  return JSON.stringify([name, version, source, extras]);
}

function indexPackages(packages: readonly Installed[]): PackageIndex {
  const index = new Map<string, Installed | null>();
  const record = (key: string, pkg: Installed): void => {
    index.set(key, index.has(key) ? null : pkg);
  };
  for (const pkg of packages) {
    const name = pythonName(pkg.name);
    record(lookupKey(name, undefined, undefined, pkg.extras), pkg);
    if (pkg.version !== undefined) record(lookupKey(name, pkg.version, undefined, pkg.extras), pkg);
    if (pkg.sourceReference !== undefined) {
      record(lookupKey(name, undefined, pkg.sourceReference, pkg.extras), pkg);
      if (pkg.version !== undefined) record(lookupKey(name, pkg.version, pkg.sourceReference, pkg.extras), pkg);
    }
  }
  return index;
}

function match(index: PackageIndex, { name, exactVersion, source, extras }: PythonRequirement): Installed | undefined {
  return index.get(lookupKey(name, exactVersion, source, extras)) ?? undefined;
}

function links(packages: readonly Installed[], index: PackageIndex, byExtras: boolean) {
  const edges: LockEdge[] = [];
  let incomplete = false;
  for (const pkg of packages) {
    const targets = new Set<string>();
    for (const request of pkg.dependencies) {
      const to = match(index, byExtras ? request : { ...request, extras: undefined });
      if (to === undefined) incomplete = true;
      else targets.add(to.id);
    }
    for (const to of targets) edges.push({ from: pkg.id, to });
  }
  return { edges, incomplete };
}

function directEvidence(project: PythonProject | undefined, index: PackageIndex, byExtras: boolean) {
  const direct = new Map<string, Set<string>>();
  let complete = project?.complete === true;
  for (const request of project?.declarations ?? []) {
    const pkg = match(index, byExtras ? request : { ...request, extras: undefined });
    if (pkg === undefined) complete = false;
    else {
      const labels = direct.get(pkg.id) ?? new Set<string>();
      if (request.group !== undefined) labels.add(request.group);
      direct.set(pkg.id, labels);
    }
  }
  return { direct, complete };
}

export function pythonGraph(format: 'poetry' | 'pdm', installed: readonly Installed[], project?: PythonProject): LockGraph {
  const index = indexPackages(installed);
  const byExtras = format === 'pdm';
  const { edges, incomplete } = links(installed, index, byExtras);
  const { direct, complete } = directEvidence(project, index, byExtras);
  const root = project?.id;
  if (root !== undefined) {
    for (const to of direct.keys()) edges.push({ from: root, to });
  }
  const packages = installed.map((pkg): LockPackage => {
    const { name, id, version, source, ranges, groups, hashes } = pkg;
    const labels = direct.get(id);
    return { id, name, ...(version !== undefined ? { version } : {}), source, ...ranges, groups: groups ?? [...labels ?? []].sort(),
      direct: labels !== undefined ? true : complete ? false : 'unknown',
      ...(hashes.length === 1 ? { integrity: hashes[0] } : {}) };
  });
  const losses: Loss[] = [];
  if (incomplete || !complete || root === undefined) losses.push('edges');
  if (root === undefined) losses.push('roots');
  if (!complete) losses.push('direct');
  if (packages.some(pkg => pkg.groups.length === 0)) losses.push('groups');
  if (packages.length) losses.push('licenses');
  if (installed.some(pkg => pkg.hashes.length > 1)) losses.push('integrity');
  return { format, ecosystem: 'pypi', packages, edges, roots: root === undefined ? [] : [root], losses };
}
