import { jsrPurl, npmPurl, splitNameAt } from './js-package.js';
import { configuredMirror, registryHost } from './public-registry.js';
import { readDenoLock } from './deno-lock.js';
import type { DenoJsr, DenoLock, DenoNpm, NpmReference } from './deno-lock.js';
import type { LockEdge, LockFormat, LockGraph, LockInput, LockPackage, Loss } from '../model.js';

export const deno: LockFormat = { id: 'deno', ecosystem: 'deno', files: ['deno.lock'],
  edges: true, direct: true, licenses: false, integrity: true };

/** Look packages up by native id and by name, where a name stands for a package only when it is the only one. */
class Index<T extends { readonly id: string; readonly name: string }> {
  private readonly ids = new Map<string, T>();
  private readonly names = new Map<string, T | null>();

  constructor(items: readonly T[]) {
    for (const item of items) {
      this.ids.set(item.id, item);
      this.names.set(item.name, this.names.has(item.name) ? null : item);
    }
  }

  byId(id: string): T | undefined {
    return this.ids.get(id);
  }

  byName(name: string): T | undefined {
    return this.names.get(name) ?? undefined;
  }
}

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

class Resolver {
  readonly npm: Index<DenoNpm>;
  readonly jsr: Index<DenoJsr>;
  /** The only requested specifier per `scheme:name`, which a dependency without a range stands for. */
  private readonly requested = new Map<string, string | null>();

  constructor(private readonly lock: DenoLock) {
    this.npm = new Index(lock.npm);
    this.jsr = new Index(lock.jsr);
    for (const specifier of lock.specifiers.keys()) {
      const { name, rest } = splitNameAt(specifier.slice(4));
      const key = specifier.slice(0, 4) + name;
      if (rest !== undefined) this.requested.set(key, this.requested.has(key) ? null : specifier);
    }
  }

  /** Resolve a requested specifier such as `npm:chalk@^5`, `jsr:@std/path@1` or, in v2, `chalk@5`. */
  specifier(specifier: string): DenoNpm | DenoJsr | undefined {
    const { lock } = this;
    const resolved = lock.specifiers.get(specifier);
    if (lock.layout === 2) return resolved === undefined ? undefined : this.npm.byId(resolved.replace(/^npm:/, ''));
    const scheme = specifier.slice(0, 4);
    if (scheme !== 'npm:' && scheme !== 'jsr:') return undefined;
    const index: Index<DenoNpm | DenoJsr> = scheme === 'npm:' ? this.npm : this.jsr;
    const { name, rest } = splitNameAt(specifier.slice(4));
    if (resolved !== undefined) {
      // v3 records a locator (`npm:name@version`); v4 and v5 record the version alone.
      const locator = resolved.startsWith(scheme) ? resolved.slice(4) : undefined;
      return locator !== undefined ? index.byId(locator) : index.byId(name + '@' + resolved) ?? index.byId(resolved);
    }
    if (rest !== undefined) return index.byId(name + '@' + rest);
    const only = this.requestOf(specifier);
    return only !== specifier ? this.specifier(only) : index.byName(name);
  }

  /** The specifiers key a dependency goes through: JSR package dependencies in v4 and v5 drop the range when one specifier requests that name. */
  requestOf(specifier: string): string {
    if (this.lock.specifiers.has(specifier)) return specifier;
    const { name, rest } = splitNameAt(specifier.slice(4));
    return rest === undefined ? this.requested.get(specifier.slice(0, 4) + name) ?? specifier : specifier;
  }

  reference({ name, id }: NpmReference): DenoNpm | undefined {
    return id === undefined ? this.npm.byName(name) : this.npm.byId(id);
  }
}

function directRequests(lock: DenoLock, resolver: Resolver): { requests: readonly string[]; exact: boolean } {
  if (lock.workspace !== undefined) return { requests: lock.workspace, exact: true };
  // Without a workspace record the specifiers are what the code imports, plus requirements of JSR packages.
  const transitive = new Set(lock.jsr.flatMap(pkg => pkg.dependencies.map(dependency => resolver.requestOf(dependency))));
  const requests = [...lock.specifiers.keys()].filter(specifier => !transitive.has(specifier));
  return { requests, exact: requests.length === lock.specifiers.size };
}

export function readDeno(input: LockInput): LockGraph {
  const lock = readDenoLock(input.text);
  const resolver = new Resolver(lock);
  const ids = npmIds(lock.npm);
  const idOf = (pkg: DenoNpm | DenoJsr): string => isNpm(pkg) ? ids.get(pkg.id)! : jsrPurl(pkg.name, pkg.version);
  const jsrIds = new Set(lock.jsr.map(pkg => jsrPurl(pkg.name, pkg.version)));
  if (jsrIds.size !== lock.jsr.length || new Set(ids.values()).size !== lock.npm.length) throw new Error('Duplicate Deno package identity');
  const edges: LockEdge[] = [];
  let unresolved = false;
  const link = (from: string, targets: readonly (DenoNpm | DenoJsr | undefined)[], required: boolean): void => {
    const seen = new Set<string>();
    for (const target of targets) {
      if (target === undefined) {
        if (required) unresolved = true;
        continue;
      }
      const to = idOf(target);
      if (seen.has(to)) continue;
      seen.add(to);
      edges.push({ from, to });
    }
  };
  for (const pkg of lock.npm) {
    link(idOf(pkg), pkg.dependencies.map(reference => resolver.reference(reference)), true);
    link(idOf(pkg), pkg.optionalDependencies.map(reference => resolver.reference(reference)), false);
  }
  for (const pkg of lock.jsr) link(idOf(pkg), pkg.dependencies.map(specifier => resolver.specifier(specifier)), true);
  const { requests, exact } = directRequests(lock, resolver);
  const recorded = lock.workspace !== undefined || lock.specifiers.size > 0;
  const direct = new Set<string>();
  let missingDirect = false;
  for (const request of requests) {
    const target = resolver.specifier(request);
    // A request the lockfile does not resolve was never installed; one it resolves to a missing package is a gap.
    if (target) direct.add(idOf(target));
    else if (lock.specifiers.has(request)) missingDirect = true;
  }
  const packages = [...lock.npm, ...lock.jsr].sort((left, right) => left.line - right.line).map((pkg): LockPackage => {
    const id = idOf(pkg);
    const tarball = isNpm(pkg) ? pkg.tarball : undefined;
    // Deno writes an empty entry for a locally patched npm package.
    const known = !isNpm(pkg) || pkg.integrity !== undefined || tarball !== undefined;
    return { id, name: pkg.name, version: pkg.version, source: known ? 'registry' : 'unknown',
      ...input.detectPublicRegistry && registryHost(tarball, 'registry.npmjs.org') ? { publicRegistry: true as const } : {},
      ...(configuredMirror(tarball, input.registryMirrors?.npm) ? { mirrorRegistry: true as const } : {}),
      ...pkg.integrity === undefined ? {} : { integrity: pkg.integrity },
      groups: [], direct: direct.has(id) ? true : recorded ? false : 'unknown', line: pkg.line, endLine: pkg.endLine };
  });
  const losses: Loss[] = [];
  if (unresolved) losses.push('edges');
  losses.push('roots');
  if (packages.length && (!recorded || !exact || missingDirect)) losses.push('direct');
  if (packages.length) losses.push('groups', 'licenses');
  return { format: 'deno', ecosystem: 'deno', packages, edges, roots: [], losses };
}
