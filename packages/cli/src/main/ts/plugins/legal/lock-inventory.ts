import { createHash } from 'node:crypto';
import { dependencyFacts } from '@repometry/core/internal/model/dependency-inventory.js';
import { licenseLockKind } from '@repometry/core/internal/model/license-evidence.js';
import type { LicenseEvidenceFile } from '@repometry/core/internal/model/license-evidence.js';
import type { LockFormat, LockGraph, LockPackage } from '@repometry/lockparse';
import { readComposerLock } from './composer-lock.js';
import type { Dependency, RawDependencySource } from './dependencies.js';
import { readNpmLock } from './npm-lock.js';
import { missingPackageLicense, packageStoreHint, packageStoreLicenses } from './package-store-licenses.js';
import { listsDependencies } from './unverified-lock.js';

const utf8 = new TextDecoder('utf-8', { fatal: true });

export async function readLockfile({ path, companions, repositoryRoot }: LicenseEvidenceFile, text: string): Promise<RawDependencySource[]> {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const kind = licenseLockKind(name);
  if (kind === 'npm') {
    const inventory = readNpmLock(text);
    return [inventory === undefined ? { path, packages: [], unverified: true } : { path, ...inventory }];
  }
  if (kind === 'unverified') return unverified(path, name, text);
  if (kind === undefined) return [];

  const { parse, composerEvidence, formats } = await import('@repometry/lockparse');
  const manifests = companions && Object.fromEntries(companions.map(file => [file.path, utf8.decode(file.bytes)]));
  const graph = parse({ path, text, manifests, detectPublicRegistry: name === 'pubspec.lock',
    recordLocalPackageEvidence: name === 'Package.resolved' || name === 'mix.lock' });
  if ('error' in graph) {
    // Preserve historically accepted Composer entries that predate coordinate validation.
    if (kind === 'composer') return [{ path, packages: readComposerLock(text, composerEvidence) }];
    // Earlier versions recognised several lockfiles before their full formats were supported.
    const fallback = unverified(path, name, text);
    if (fallback.length) return fallback;
    throw new Error('Could not parse ' + name + ' (' + graph.error.code + ')');
  }
  const reader = formats.find(({ id }) => id === graph.format)!;
  return parsedLockfile(path, graph, reader, repositoryRoot);
}

function unverified(path: string, name: string, text: string): RawDependencySource[] {
  return listsDependencies(name, text) ? [{ path, packages: [], unverified: true }] : [];
}

async function parsedLockfile(path: string, { packages: locked, ...graph }: LockGraph, reader: LockFormat, repositoryRoot?: string): Promise<RawDependencySource[]> {
  const roots = new Set(graph.roots);
  const { format, losses, edges } = graph;
  const dependencies = locked.filter(row => !roots.has(row.id));
  const packages = await packageStoreLicenses(format, path, repositoryRoot, dependencies);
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
  const facts = dependencyFacts.filter(fact => fact === 'license' && hasLocalStore
    ? packages.some(row => row.license !== undefined)
    : available[fact] && !losses.some(loss => loss === (fact === 'license' ? 'licenses' : fact)));
  const unverified = hasLocalStore ? packages.some(missingPackageLicense)
    : losses.includes('licenses') && packages.length > 0 && packages.every(row => row.license === undefined);
  return [{ path, facts, packages: packages.map(row => ({ ...legacyDependency(row),
    id: replaceId(row.id), direct: row.direct, source: row.source, ...(row.integrity === undefined ? {} : { integrity: row.integrity }),
    ...(row.licenseSource === undefined ? {} : { licenseSource: row.licenseSource }) })),
    lockfile: { ...graph, roots: graph.roots.map(replaceId), edges: edges.map(({ from, to }) => ({ from: replaceId(from), to: replaceId(to) })) },
    ...(unverified ? { unverified: true } : {}) }];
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
