import { pypi, pythonName } from './python-package.js';
import { projectFor } from './python-project.js';
import { configuredMirror, registryHost } from './public-registry.js';
import { readUvLock } from './uv-lock.js';
import type { Reference, UvEntry } from './uv-lock.js';
import type { LockEdge, LockFormat, LockGraph, LockInput, LockPackage, Loss } from '../model.js';

export const uv: LockFormat = { id: 'uv', ecosystem: 'pypi', files: ['uv.lock'],
  edges: true, direct: true, licenses: false, integrity: true };

type PackageIndex = ReadonlyMap<string, UvEntry | null>;

function key(name: string, version?: string, sourceKey?: string): string {
  return JSON.stringify([name, version, sourceKey]);
}

/** Map a key to its value; a key claimed twice maps to null. */
function claim(index: Map<string, UvEntry | null>, key: string, pkg: UvEntry): void {
  index.set(key, index.has(key) ? null : pkg);
}

function indexPackages(packages: readonly UvEntry[]): PackageIndex {
  const index = new Map<string, UvEntry | null>();
  for (const pkg of packages) {
    const name = pythonName(pkg.name);
    const keys = new Set([key(name), key(name, pkg.version), key(name, undefined, pkg.source.key), key(name, pkg.version, pkg.source.key)]);
    for (const id of keys) claim(index, id, pkg);
  }
  return index;
}

const projectPaths = new Set(['.', './']);

/** Local packages by name, adding the project at the lock's own folder to the roots. */
function localPackages(packages: readonly UvEntry[], roots: Set<string>): ReadonlyMap<string, UvEntry | null> {
  const byName = new Map<string, UvEntry | null>();
  for (const pkg of packages) {
    if (pkg.source.path === undefined) continue;
    claim(byName, pythonName(pkg.name), pkg);
    if (projectPaths.has(pkg.source.path)) roots.add(pkg.id);
  }
  return byName;
}

function projectRoot(packages: readonly UvEntry[], input: LockInput): string | undefined {
  const project = projectFor(input);
  if (project?.id === undefined) return undefined;
  const matches = packages.filter(pkg => pkg.source.path !== undefined && pypi(pkg.name, pkg.version) === project.id);
  return matches.length === 1 ? matches[0]!.id : undefined;
}

function identifyRoots(packages: readonly UvEntry[], members: readonly string[], input: LockInput) {
  const roots = new Set<string>();
  const byName = localPackages(packages, roots);
  let complete = true;
  for (const name of members) {
    const member = byName.get(name);
    if (member) roots.add(member.id);
    else complete = false;
  }
  const project = roots.size === 0 && members.length === 0 ? projectRoot(packages, input) : undefined;
  if (project !== undefined) roots.add(project);
  return { roots, complete: complete && roots.size > 0 };
}

class Graph {
  readonly edges: LockEdge[] = [];
  readonly declared = new Map<string, Set<string>>();
  incomplete = false;

  constructor(private readonly index: PackageIndex) {}

  record(from: string | undefined, requests: readonly Reference[], direct: boolean): void {
    const targets = new Set<string>();
    for (const request of requests) {
      const pkg = this.index.get(key(request.name, request.version, request.sourceKey));
      if (!pkg) {
        this.incomplete = true;
        continue;
      }
      targets.add(pkg.id);
      if (direct) this.recordDirect(pkg.id, request.group);
    }
    if (from !== undefined) for (const to of targets) this.edges.push({ from, to });
  }

  private recordDirect(id: string, group: string | undefined): void {
    const labels = this.declared.get(id) ?? new Set<string>();
    if (group !== undefined) labels.add(group);
    this.declared.set(id, labels);
  }
}

function packageRow(pkg: UvEntry, declared: ReadonlyMap<string, ReadonlySet<string>>, complete: boolean,
  input: LockInput): LockPackage {
  const groups = declared.get(pkg.id);
  const { name, id, version, ranges, source, digests } = pkg;
  return { id, name, ...(version === undefined ? {} : { version }), ...ranges, source: source.kind,
    groups: [...groups ?? []].sort(), direct: groups !== undefined ? true : complete ? false : 'unknown',
    ...(input.detectPublicRegistry && registryHost(source.registry, 'pypi.org') ? { publicRegistry: true as const } : {}),
    ...(configuredMirror(source.registry, input.registryMirrors?.pypi) ? { mirrorRegistry: true as const } : {}),
    ...(digests.length === 1 ? { integrity: digests[0] } : {}) };
}

export function readUv(input: LockInput): LockGraph {
  const lock = readUvLock(input.text);
  const { roots, complete } = identifyRoots(lock.packages, lock.members, input);
  const graph = new Graph(indexPackages(lock.packages));
  const manifestRoot = roots.size === 1 ? roots.values().next().value : undefined;
  for (const pkg of lock.packages) {
    const requests = pkg.id === manifestRoot ? [...pkg.requests, ...lock.manifestRequests] : pkg.requests;
    graph.record(pkg.id, requests, roots.has(pkg.id));
  }
  if (manifestRoot === undefined) graph.record(undefined, lock.manifestRequests, true);
  const completeDirect = complete && !graph.incomplete;
  const packages = lock.packages.map(pkg => packageRow(pkg, graph.declared, completeDirect, input));
  const losses: Loss[] = [];
  if (graph.incomplete || (lock.manifestRequests.length > 0 && roots.size !== 1)) losses.push('edges');
  if (!complete) losses.push('roots');
  if (!completeDirect) losses.push('direct');
  if (packages.some(row => !roots.has(row.id) && row.groups.length === 0)) losses.push('groups');
  if (packages.length) losses.push('licenses');
  if (lock.packages.some(pkg => pkg.digests.length > 1)) losses.push('integrity');
  return { format: 'uv', ecosystem: 'pypi', packages, edges: graph.edges, roots: [...roots], losses };
}
