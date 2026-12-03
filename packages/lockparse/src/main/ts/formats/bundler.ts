import { literalGemGroups } from './bundler-gemfile.js';
import { gemKey, readBundlerLock } from './bundler-lock.js';
import type { GemSpec, Requirement } from './bundler-lock.js';
import type { LockEdge, LockFormat, LockGraph, LockInput, LockPackage, Loss } from '../model.js';

export const bundler: LockFormat = { id: 'bundler', ecosystem: 'rubygems', files: ['Gemfile.lock'],
  edges: true, direct: true, licenses: false, integrity: true };

function packageUrl({ name, version, platform }: GemSpec): string {
  const base = 'pkg:gem/' + encodeURIComponent(name) + '@' + encodeURIComponent(version);
  return platform === undefined || platform === 'ruby' ? base : base + '?platform=' + encodeURIComponent(platform);
}

function dependencyIndex(specs: readonly GemSpec[]): ReadonlyMap<string, readonly GemSpec[]> {
  const index = new Map<string, GemSpec[]>();
  for (const spec of specs) {
    const siblings = index.get(spec.name) ?? [];
    siblings.push(spec);
    index.set(spec.name, siblings);
  }
  return index;
}

function matches(requirement: Requirement, index: ReadonlyMap<string, readonly GemSpec[]>): readonly GemSpec[] {
  const options = index.get(requirement.name) ?? [];
  return requirement.exactVersion === undefined ? options : options.filter(sibling => sibling.version === requirement.exactVersion);
}

function internalEdges(specs: readonly GemSpec[], index: ReadonlyMap<string, readonly GemSpec[]>) {
  const edges: LockEdge[] = [];
  let unresolved = false;
  for (const spec of specs) {
    const from = packageUrl(spec);
    const seen = new Set<string>();
    for (const dependency of spec.requirements) {
      const options = matches(dependency, index);
      if (options.length !== 1) unresolved = true;
      else seen.add(packageUrl(options[0]!));
    }
    for (const to of seen) edges.push({ from, to });
  }
  return { edges, unresolved };
}

function gemGroups({ path, manifests }: LockInput): ReadonlyMap<string, ReadonlySet<string>> {
  const filename = path.slice(0, path.lastIndexOf('/') + 1) + 'Gemfile';
  if (manifests && Object.hasOwn(manifests, filename)) {
    try {
      return literalGemGroups(manifests[filename]!);
    } catch {
      // Gemfiles are executable Ruby. Ignore companions whose groups require evaluation.
    }
  }
  return new Map();
}

export function readBundler(input: LockInput): LockGraph {
  const lock = readBundlerLock(input.text, input.registryMirrors?.rubygems);
  const labels = gemGroups(input);
  if (new Set(lock.specs.map(gemKey)).size !== lock.specs.length) throw new Error('Duplicate Bundler gem identity');
  const index = dependencyIndex(lock.specs);
  const { edges, unresolved } = internalEdges(lock.specs, index);
  const requested = new Set(lock.direct.flatMap(row => matches(row, index).map(packageUrl)));
  const missingDirect = lock.direct.some(row => matches(row, index).length === 0);
  const packages = lock.specs.map((gem): LockPackage => {
    const { name, version, source, line, endLine } = gem;
    const id = packageUrl(gem);
    const checksum = lock.checksums.get(gemKey(gem));
    const direct = requested.has(id) ? true : lock.hasDirect ? false : 'unknown';
    const groups = direct === true ? [...labels.get(name) ?? []].sort() : [];
    return { id, name, version, source, line, endLine, groups, direct,
      ...(input.detectPublicRegistry && gem.publicRegistry ? { publicRegistry: true as const } : {}),
      ...(gem.mirrorRegistry ? { mirrorRegistry: true as const } : {}),
      ...(checksum === undefined ? {} : { integrity: 'sha256:' + checksum }) };
  });
  const losses: Loss[] = [];
  if (unresolved) losses.push('edges');
  if (!lock.hasDirect || missingDirect) losses.push('direct');
  losses.push('roots');
  if (packages.some(({ groups }) => groups.length === 0)) losses.push('groups');
  if (packages.length) losses.push('licenses');
  if (lock.abiChecksums) losses.push('integrity');
  return { format: 'bundler', ecosystem: 'rubygems', packages, edges, roots: [], losses };
}
