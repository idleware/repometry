import { isRegistryEcosystem } from '@repometry/core/internal/model/dependency-registry.js';
import type { LicenseEvidenceFile } from '@repometry/core/internal/model/license-evidence.js';
import type { Lookup } from './lookup.js';
import { resolvers } from './resolvers.js';

/** A lockfile row the registry is asked about. */
export interface Target extends Lookup {
  readonly path: string;
  readonly id: string;
}

const utf8 = new TextDecoder('utf-8', { fatal: true });

/**
 * The lockfile rows whose lockfile proves they come from their ecosystem's public registry, as the advisories check
 * requires: only these names and versions leave the machine. Every other row is skipped and counted.
 */
export async function registryTargets(files: readonly LicenseEvidenceFile[], include: (path: string) => boolean) {
  const targets: Target[] = [];
  let skipped = 0;
  for (const { path, bytes, companions, unavailableCompanions, format } of files) {
    if (format !== undefined || !include(path)) continue;
    let graph;
    try {
      const { parse } = await import('@repometry/lockparse');
      const manifests = companions && Object.fromEntries(companions.map(file => [file.path, utf8.decode(file.bytes)]));
      graph = parse({ path, text: utf8.decode(bytes), manifests, unavailableManifests: unavailableCompanions, detectPublicRegistry: true });
    } catch {
      continue;
    }
    // The dependency reader reports unreadable files.
    if ('error' in graph) continue;
    const roots = new Set(graph.roots);
    // Deno marks only its npm packages as coming from the public registry.
    const ecosystem = graph.ecosystem === 'deno' ? 'npm' : graph.ecosystem;
    for (const { id, name, version, source, publicRegistry, license } of graph.packages) {
      // A license the lockfile declares wins over the registry, so there is nothing to ask.
      if (roots.has(id) || license !== undefined) continue;
      const coordinate = { name, version: version ?? '', id };
      if (!isRegistryEcosystem(ecosystem) || source !== 'registry' || !publicRegistry || !version || version.trim() !== version
        || name.trim() !== name || resolvers[ecosystem].url(coordinate) === undefined) {
        skipped++;
        continue;
      }
      targets.push({ path, id, ecosystem, name, version, coordinate });
    }
  }
  return { targets, skipped };
}
