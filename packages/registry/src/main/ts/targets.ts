import { isRegistryEcosystem } from '@repometry/core/internal/model/dependency-registry.js';
import type { LicenseEvidenceFile } from '@repometry/core/internal/model/license-evidence.js';
import type { Lookup } from './lookup.js';
import { hasNuGetOrigin } from './nuget-origin.js';
import { resolverFor } from './resolvers.js';
import type { RegistryMirrors } from './mirrors.js';

/** A lockfile row the registry is asked about. */
export interface Target extends Lookup {
  readonly path: string;
  readonly id: string;
}

const utf8 = new TextDecoder('utf-8', { fatal: true });

/**
 * The lockfile rows whose committed inputs identify a public registry or a configured mirror. Only these names and versions leave the machine. Every other row is skipped and counted.
 */
export async function registryTargets(files: readonly LicenseEvidenceFile[], include: (path: string) => boolean, mirrors: RegistryMirrors = new Map()) {
  const registryMirrors = Object.fromEntries([...mirrors].map(([ecosystem, base]) => [ecosystem, base.origin]));
  const targets: Target[] = [];
  let skipped = 0;
  for (const { path, bytes, companions, unavailableCompanions, format } of files) {
    if (format !== undefined || !include(path)) continue;
    let graph;
    let manifests: Record<string, string> | undefined;
    try {
      const { parse } = await import('@repometry/lockparse');
      manifests = companions && Object.fromEntries(companions.map(file => [file.path, utf8.decode(file.bytes)]));
      graph = parse({ path, text: utf8.decode(bytes), manifests, unavailableManifests: unavailableCompanions, detectPublicRegistry: true, registryMirrors });
    } catch {
      continue;
    }
    // The dependency reader reports unreadable files.
    if ('error' in graph) continue;
    const roots = new Set(graph.roots);
    // Deno marks only its npm packages as coming from the public registry.
    const ecosystem = graph.ecosystem === 'deno' ? 'npm' : graph.ecosystem;
    const nugetOrigin = ecosystem === 'nuget' && hasNuGetOrigin(manifests, unavailableCompanions, mirrors.get('nuget'));
    for (const { id, name, version, source, publicRegistry, mirrorRegistry, license } of graph.packages) {
      // A license the lockfile declares wins over the registry, so there is nothing to ask.
      if (roots.has(id) || license !== undefined) continue;
      const coordinate = { name, version: version ?? '', id };
      const hasOrigin = source === 'registry' && (publicRegistry || mirrorRegistry)
        || source === 'url' && mirrorRegistry || source === 'unknown' && nugetOrigin;
      if (!isRegistryEcosystem(ecosystem) || !hasOrigin || !version || version.trim() !== version
        || name.trim() !== name || resolverFor(ecosystem)?.url(coordinate) === undefined) {
        skipped++;
        continue;
      }
      targets.push({ path, id, ecosystem, name, version, coordinate });
    }
  }
  return { targets, skipped };
}
