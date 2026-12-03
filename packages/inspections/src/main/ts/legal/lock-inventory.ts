import { createHash } from 'node:crypto';
import { dependencyFacts } from '@repometry/core/internal/model/dependency-inventory.js';
import { licenseLockKind } from '@repometry/core/internal/model/license-evidence.js';
import type { LicenseEvidenceFile } from '@repometry/core/internal/model/license-evidence.js';
import type { LockFormat, LockGraph, LockPackage } from '@repometry/lockparse';
import { readComposerLock } from './composer-lock.js';
import type { Dependency, RawDependencySource } from './dependencies.js';
import { missingPackageLicense, packageStoreHint, packageStoreLicenses } from './package-store-licenses.js';
import { listsDependencies } from './unverified-lock.js';

const npmFacts = ['direct', 'integrity', 'installScripts', 'deprecated', 'edges', 'license'] as const;
const utf8 = new TextDecoder('utf-8', { fatal: true });

/** Reads a lockfile's dependencies. Registry licenses, by row ID, fill rows that neither the lockfile nor a local store license. */
export async function readLockfile({ path, companions, unavailableCompanions, repositoryRoot }: LicenseEvidenceFile, text: string,
  registry: ReadonlyMap<string, string> = new Map()): Promise<RawDependencySource[]> {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const kind = licenseLockKind(name);
  if (kind === 'unverified') return unverified(path, name, text);
  if (kind === undefined) return [];

  const { detect, parse, composerEvidence, formats } = await import('@repometry/lockparse');
  const npm = detect(path, text) === 'npm';
  const manifests = companions && Object.fromEntries(companions.map(file => [file.path, utf8.decode(file.bytes)]));
  const graph = parse({ path, text, manifests, unavailableManifests: unavailableCompanions, detectPublicRegistry: npm || name === 'yarn.lock' || name === 'pubspec.lock',
    recordLocalPackageEvidence: name === 'Package.resolved' || name === 'mix.lock' });
  if ('error' in graph) {
    if (npm) {
      if (graph.error.code === 'unsupported-version') return [{ path, packages: [], unverified: true }];
      throw new Error(graph.error.message);
    }
    // Preserve historically accepted Composer entries that predate coordinate validation.
    if (kind === 'composer') return [{ path, packages: readComposerLock(text, composerEvidence) }];
    // Earlier versions recognised several lockfiles before their full formats were supported.
    const fallback = unverified(path, name, text);
    if (fallback.length) return fallback;
    throw new Error('Could not parse ' + name + ' (' + graph.error.code + ')');
  }
  if (graph.format === 'npm') return [npmInventory(path, graph, registry)];
  const reader = formats.find(({ id }) => id === graph.format)!;
  return parsedLockfile(path, graph, reader, repositoryRoot, registry);
}

function npmInventory(path: string, graph: LockGraph, registry: ReadonlyMap<string, string>): RawDependencySource {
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

function unverified(path: string, name: string, text: string): RawDependencySource[] {
  return listsDependencies(name, text) ? [{ path, packages: [], unverified: true }] : [];
}

async function parsedLockfile(path: string, { packages: locked, ...graph }: LockGraph, reader: LockFormat, repositoryRoot: string | undefined,
  registry: ReadonlyMap<string, string>): Promise<RawDependencySource[]> {
  const roots = new Set(graph.roots);
  const { format, losses, edges } = graph;
  const dependencies = locked.filter(row => !roots.has(row.id));
  const packages = withRegistryLicenses(await packageStoreLicenses(format, path, repositoryRoot, dependencies), registry);
  const hasLocalStore = packageStoreHint(format) !== undefined;
  if (format === 'cargo' && packages.length === 1 && packages[0]?.source === 'path'
    && !roots.size && !edges.length && losses.includes('roots')) return [];
  if (format === 'uv' && roots.size && !packages.length) return [];

  if (format === 'composer' && !roots.size && !edges.length) {
    return [{ path, packages: packages.map(({ source, integrity, ...row }) => ({ ...legacyDependency(row),
      ...(source === 'unknown' ? {} : { source }), ...(integrity === undefined ? {} : { integrity }),
    })) }];
  }
  const ids = new Map(locked.map(({ id }) => [id, storedIdentity(id)]));
  const replaceId = (id: string) => ids.get(id) ?? id;
  const integrity = reader.integrity && (format !== 'composer' || packages.some(row => row.integrity !== undefined));
  const available = { direct: reader.direct, edges: reader.edges, integrity, license: reader.licenses,
    installScripts: false, deprecated: false };
  const fromRegistry = packages.some(row => row.licenseSource === 'registry');
  const facts = dependencyFacts.filter(fact => fact === 'license' && (hasLocalStore || fromRegistry)
    ? packages.some(row => row.license !== undefined)
    : available[fact] && !losses.some(loss => loss === (fact === 'license' ? 'licenses' : fact)));
  // Without a local store, a lockfile that declares no license is unverified for the rows the registry did not license.
  const unverified = hasLocalStore ? packages.some(missingPackageLicense)
    : losses.includes('licenses') && packages.some(missingPackageLicense)
      && packages.every(row => row.license === undefined || row.licenseSource === 'registry');
  return [{ path, facts, packages: packages.map(row => ({ ...legacyDependency(row),
    id: replaceId(row.id), direct: row.direct, source: row.source, ...(row.integrity === undefined ? {} : { integrity: row.integrity }),
    ...(row.licenseSource === undefined ? {} : { licenseSource: row.licenseSource }),
    ...(row.registryOrigin === undefined ? {} : { registryOrigin: row.registryOrigin }) })),
    lockfile: { ...graph, roots: graph.roots.map(replaceId), edges: edges.map(({ from, to }) => ({ from: replaceId(from), to: replaceId(to) })) },
    ...(unverified ? { unverified: true } : {}) }];
}

function withRegistryLicenses<T extends LockPackage & Pick<Dependency, 'licenseSource'>>(packages: readonly T[],
  registry: ReadonlyMap<string, string>): readonly (T & Pick<Dependency, 'licenseSource'>)[] {
  if (!registry.size) return packages;
  return packages.map(row => {
    const license = row.license === undefined ? registry.get(row.id) : undefined;
    return license === undefined ? row : { ...row, license, licenseSource: 'registry' as const };
  });
}

function legacyDependency({ name, version, license, groups, line, endLine }: Pick<LockPackage, 'name' | 'version' | 'license' | 'groups' | 'line' | 'endLine'>): Dependency {
  return { name, groups, ...(version === undefined ? {} : { version }), ...(license === undefined ? {} : { license }), line, endLine };
}

/** Origin identifiers may contain private package-source credentials. Keep identity without persisting the URL. */
function storedIdentity(id: string): string {
  if (!id.startsWith('pkg:cargo/') || !id.includes('?')) return id;
  const separator = id.indexOf('?');
  return id.slice(0, separator) + '?source_hash=' + createHash('sha256').update(id.slice(separator + 1)).digest('hex');
}
