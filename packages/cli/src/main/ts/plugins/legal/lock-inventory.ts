import { createHash } from 'node:crypto';
import { licenseLockKind } from '@repometry/core/internal/model/license-evidence.js';
import type { LicenseEvidenceFile } from '@repometry/core/internal/model/license-evidence.js';
import type { LockGraph, LockPackage } from '@repometry/lockparse';
import { readComposerLock } from './composer-lock.js';
import type { Dependency, RawDependencySource } from './dependencies.js';
import { readNpmLock } from './npm-lock.js';
import { listsDependencies } from './unverified-lock.js';

const utf8 = new TextDecoder('utf-8', { fatal: true });

export async function readLockfile({ path, companions }: LicenseEvidenceFile, text: string): Promise<RawDependencySource[]> {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const kind = licenseLockKind(name);
  if (kind === 'npm') {
    const packages = readNpmLock(text);
    return [packages === undefined ? { path, packages: [], unverified: true } : { path, packages }];
  }
  if (kind === 'unverified') return unverified(path, name, text);
  if (kind === undefined) return [];

  const { parse } = await import('@repometry/lockparse');
  const manifests = companions && Object.fromEntries(companions.map(file => [file.path, utf8.decode(file.bytes)]));
  const graph = parse({ path, text, manifests });
  if ('error' in graph) {
    // Preserve historically accepted Composer entries that predate coordinate validation.
    if (kind === 'composer') return [{ path, packages: readComposerLock(text) }];
    // Earlier versions recognised several lockfiles before their full formats were supported.
    const fallback = unverified(path, name, text);
    if (fallback.length) return fallback;
    throw new Error('Could not parse ' + name + ' (' + graph.error.code + ')');
  }
  return parsedLockfile(path, graph);
}

function unverified(path: string, name: string, text: string): RawDependencySource[] {
  return listsDependencies(name, text) ? [{ path, packages: [], unverified: true }] : [];
}

function parsedLockfile(path: string, { packages: locked, ...graph }: LockGraph): RawDependencySource[] {
  const roots = new Set(graph.roots);
  const packages = locked.filter(row => !roots.has(row.id));
  const { format, losses, edges } = graph;
  if (format === 'cargo' && packages.length === 1 && packages[0]?.source === 'path'
    && !roots.size && !edges.length && losses.includes('roots')) return [];
  if (format === 'uv' && roots.size && !packages.length) return [];

  if (format === 'composer' && !roots.size && !edges.length) {
    return [{ path, packages: packages.map(legacyDependency) }];
  }
  const ids = new Map(locked.map(({ id }) => [id, storedIdentity(id)]));
  const replaceId = (id: string) => ids.get(id) ?? id;
  return [{ path, packages: packages.map(row => ({ ...legacyDependency(row),
    id: replaceId(row.id), direct: row.direct, source: row.source, ...(row.integrity === undefined ? {} : { integrity: row.integrity }) })),
    lockfile: { ...graph, roots: graph.roots.map(replaceId), edges: edges.map(({ from, to }) => ({ from: replaceId(from), to: replaceId(to) })) },
    ...(losses.includes('licenses') && packages.length > 0 && packages.every(row => row.license === undefined) ? { unverified: true } : {}) }];
}

function legacyDependency({ name, version, license, groups, line, endLine }: LockPackage): Dependency {
  return { name, groups, ...(version === undefined ? {} : { version }), ...(license === undefined ? {} : { license }), line, endLine };
}

/** Origin identifiers may contain private package-source credentials. Keep identity without persisting the URL. */
function storedIdentity(id: string): string {
  if (!id.startsWith('pkg:cargo/') || !id.includes('?')) return id;
  const separator = id.indexOf('?');
  return id.slice(0, separator) + '?source_hash=' + createHash('sha256').update(id.slice(separator + 1)).digest('hex');
}
