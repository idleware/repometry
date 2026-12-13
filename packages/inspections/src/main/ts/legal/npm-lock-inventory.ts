import type { LockGraph, LockPackage } from '@repometry/lockparse';
import type { Dependency, RawDependencySource } from './dependencies.js';
import { missingPackageLicense } from './package-store-licenses.js';

const npmFacts = ['direct', 'integrity', 'installScripts', 'deprecated', 'edges', 'license'] as const;

export function npmInventory(path: string, graph: LockGraph, registry: ReadonlyMap<string, string>): RawDependencySource {
  const { formatVersion, packages: locked, roots, edges, losses } = graph;
  const legacy = formatVersion === 1;
  const rootIds = new Set(roots);
  // These ordinals are the persisted IDs, including the gaps left by workspace roots.
  const ids = new Map(locked.map(({ id }, index) => [id, index.toString(36)]));
  const packages = withRegistryLicenses(locked.filter(({ id }) => !rootIds.has(id)), registry).map(row => {
    const { name, version, license, groups, id, source, publicRegistry, hasIntegrity, installScripts, deprecated, direct, line, endLine, licenseSource } = row;
    return { name, ...(version === undefined ? {} : { version }), ...(license === undefined ? {} : { license }), groups,
      ...(source === 'unknown' || (legacy && source === 'registry' && !publicRegistry) ? {} : { source }),
      ...(hasIntegrity === undefined ? {} : { hasIntegrity }), ...(installScripts === undefined ? {} : { installScripts }),
      ...(deprecated === undefined ? {} : { deprecated }), id: ids.get(id)!, direct, line, endLine,
      ...(licenseSource === undefined ? {} : { licenseSource }) };
  });
  const facts = legacy ? npmFacts.filter(fact => fact === 'license' ? packages.some(row => row.license !== undefined)
    : !losses.some(loss => loss === fact)) : npmFacts;
  return { path, packages, facts, lockfile: { format: 'npm-' + formatVersion, ecosystem: graph.ecosystem,
    roots: roots.map(id => ids.get(id)!), edges: edges.map(({ from, to }) => ({ from: ids.get(from)!, to: ids.get(to)! })),
    losses: legacy ? losses : losses.filter(loss => loss === 'edges') },
    ...(legacy && packages.some(missingPackageLicense) ? { unverified: true } : {}) };
}

export function withRegistryLicenses<T extends LockPackage & Pick<Dependency, 'licenseSource'>>(packages: readonly T[],
  registry: ReadonlyMap<string, string>): readonly (T & Pick<Dependency, 'licenseSource'>)[] {
  if (!registry.size) return packages;
  return packages.map(row => {
    const license = row.license === undefined ? registry.get(row.id) : undefined;
    return license === undefined ? row : { ...row, license, licenseSource: 'registry' as const };
  });
}
