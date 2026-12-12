import { jsrPurl, npmPurl } from './js-package.js';
import { configuredMirror, registryHost } from './public-registry.js';
import { readDenoLock } from './deno-lock.js';
import type { DenoJsr, DenoLock, DenoNpm } from './deno-lock.js';
import { directRequests, Resolver } from './deno-resolve.js';
import type { LockEdge, LockFormat, LockGraph, LockInput, LockPackage, Loss } from '../model.js';

export const deno: LockFormat = { id: 'deno', ecosystem: 'deno', files: ['deno.lock'],
  edges: true, direct: true, licenses: false, integrity: true };

function isNpm(pkg: DenoNpm | DenoJsr): pkg is DenoNpm {
  return 'optionalDependencies' in pkg;
}

/** Package URLs; peer variants of one name and version are told apart by their peer suffix. */
function npmIds(npm: readonly DenoNpm[]): Map<string, string> {
  const variants = new Map<string, number>();
  for (const { name, version } of npm) variants.set(npmPurl(name, version), (variants.get(npmPurl(name, version)) ?? 0) + 1);
  return new Map(npm.map(({ id, name, version, peers }) => [id, peers === undefined || variants.get(npmPurl(name, version)) === 1
    ? npmPurl(name, version) : npmPurl(name, version, [['peers', peers]])]));
}

type Target = DenoNpm | DenoJsr;

/** Add an edge to each distinct target and tell whether a target is missing. */
function link(edges: LockEdge[], from: string, targets: readonly (Target | undefined)[], idOf: (pkg: Target) => string): boolean {
  const seen = new Set<string>();
  let missing = false;
  for (const target of targets) {
    const to = target && idOf(target);
    missing ||= to === undefined;
    if (to === undefined || seen.has(to)) continue;
    seen.add(to);
    edges.push({ from, to });
  }
  return missing;
}

function edgesOf(lock: DenoLock, resolver: Resolver, idOf: (pkg: Target) => string): { edges: LockEdge[]; unresolved: boolean } {
  const edges: LockEdge[] = [];
  let unresolved = false;
  for (const pkg of lock.npm) {
    unresolved = link(edges, idOf(pkg), pkg.dependencies.map(reference => resolver.reference(reference)), idOf) || unresolved;
    link(edges, idOf(pkg), pkg.optionalDependencies.map(reference => resolver.reference(reference)), idOf);
  }
  for (const pkg of lock.jsr) {
    unresolved = link(edges, idOf(pkg), pkg.dependencies.map(specifier => resolver.specifier(specifier)), idOf) || unresolved;
  }
  return { edges, unresolved };
}

function directOf(lock: DenoLock, resolver: Resolver, idOf: (pkg: Target) => string):
  { direct: Set<string>; missing: boolean; exact: boolean } {
  const { requests, exact } = directRequests(lock, resolver);
  const direct = new Set<string>();
  let missing = false;
  for (const request of requests) {
    const target = resolver.specifier(request);
    // A request the lockfile does not resolve was never installed; one it resolves to a missing package is a gap.
    if (target) direct.add(idOf(target));
    else missing ||= lock.specifiers.has(request);
  }
  return { direct, missing, exact };
}

function packageOf(pkg: Target, id: string, direct: boolean | 'unknown', input: LockInput): LockPackage {
  const tarball = isNpm(pkg) ? pkg.tarball : undefined;
  // Deno writes an empty entry for a locally patched npm package.
  const known = !isNpm(pkg) || pkg.integrity !== undefined || tarball !== undefined;
  return { id, name: pkg.name, version: pkg.version, source: known ? 'registry' : 'unknown',
    ...input.detectPublicRegistry && registryHost(tarball, 'registry.npmjs.org') ? { publicRegistry: true as const } : {},
    ...(configuredMirror(tarball, input.registryMirrors?.npm) ? { mirrorRegistry: true as const } : {}),
    ...pkg.integrity === undefined ? {} : { integrity: pkg.integrity },
    groups: [], direct, line: pkg.line, endLine: pkg.endLine };
}

export function readDeno(input: LockInput): LockGraph {
  const lock = readDenoLock(input.text);
  const resolver = new Resolver(lock);
  const ids = npmIds(lock.npm);
  const idOf = (pkg: Target): string => isNpm(pkg) ? ids.get(pkg.id)! : jsrPurl(pkg.name, pkg.version);
  const jsrIds = new Set(lock.jsr.map(pkg => jsrPurl(pkg.name, pkg.version)));
  if (jsrIds.size !== lock.jsr.length || new Set(ids.values()).size !== lock.npm.length) throw new Error('Duplicate Deno package identity');
  const { edges, unresolved } = edgesOf(lock, resolver, idOf);
  const { direct, missing, exact } = directOf(lock, resolver, idOf);
  const recorded = lock.workspace !== undefined || lock.specifiers.size > 0;
  const absent = recorded ? false : 'unknown';
  const packages = [...lock.npm, ...lock.jsr].sort((left, right) => left.line - right.line)
    .map(pkg => {
      const id = idOf(pkg);
      return packageOf(pkg, id, direct.has(id) || absent, input);
    });
  const losses: Loss[] = [];
  if (unresolved) losses.push('edges');
  losses.push('roots');
  if (packages.length && (!recorded || !exact || missing)) losses.push('direct');
  if (packages.length) losses.push('groups', 'licenses');
  return { format: 'deno', ecosystem: 'deno', packages, edges, roots: [], losses };
}
