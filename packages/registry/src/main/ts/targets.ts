import { isRegistryEcosystem } from '@repometry/core/internal/dependencies.js';
import type { LicenseEvidenceFile, RegistryEcosystem } from '@repometry/core/internal/dependencies.js';
import type { LockPackage } from '@repometry/lockparse';
import type { Lookup } from './lookup.js';
import { hasNuGetOrigin } from './nuget-origin.js';
import { resolverFor } from './resolvers.js';
import type { Coordinate } from './resolvers.js';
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
  for (const file of files) {
    if (file.format !== undefined || !include(file.path)) continue;
    // The dependency reader reports unreadable files.
    const read = await readGraph(file, registryMirrors);
    if (read !== undefined) skipped += collectTargets(file, read, mirrors, targets);
  }
  return { targets, skipped };
}

/** Pushes the rows of one lockfile to ask about and returns how many it skipped. */
function collectTargets(file: LicenseEvidenceFile, { graph, manifests }: ReadGraph, mirrors: RegistryMirrors, targets: Target[]): number {
  const roots = new Set(graph.roots);
  // Deno marks only its npm packages as coming from the public registry.
  const ecosystem = graph.ecosystem === 'deno' ? 'npm' : graph.ecosystem;
  const nugetOrigin = ecosystem === 'nuget' && hasNuGetOrigin(manifests, file.unavailableCompanions, mirrors.get('nuget'));
  let skipped = 0;
  for (const item of graph.packages) {
    const { id, name, version, license } = item;
    // A license the lockfile declares wins over the registry, so there is nothing to ask.
    if (roots.has(id) || license !== undefined) continue;
    const coordinate = { name, version: version ?? '', id };
    if (hasOrigin(item, nugetOrigin) && isAskable(ecosystem, coordinate)) {
      targets.push({ path: file.path, id, ecosystem, name, version: coordinate.version, coordinate });
    } else skipped++;
  }
  return skipped;
}

type ReadGraph = NonNullable<Awaited<ReturnType<typeof readGraph>>>;

async function readGraph({ path, bytes, companions, unavailableCompanions }: LicenseEvidenceFile, registryMirrors: Record<string, string>) {
  try {
    const { parse } = await import('@repometry/lockparse');
    const manifests = companions && Object.fromEntries(companions.map(file => [file.path, utf8.decode(file.bytes)]));
    const graph = parse({ path, text: utf8.decode(bytes), manifests, unavailableManifests: unavailableCompanions, detectPublicRegistry: true, registryMirrors });
    return 'error' in graph ? undefined : { graph, manifests };
  } catch {
    return undefined;
  }
}

function hasOrigin({ source, publicRegistry, mirrorRegistry }: LockPackage, nugetOrigin: boolean): boolean {
  switch (source) {
    case 'registry': return publicRegistry === true || mirrorRegistry === true;
    case 'url': return mirrorRegistry === true;
    case 'unknown': return nugetOrigin;
    default: return false;
  }
}

/** A registry ecosystem and a clean name and version that its resolver can turn into a URL. */
function isAskable(ecosystem: string, coordinate: Coordinate): ecosystem is RegistryEcosystem {
  const { name, version } = coordinate;
  return isRegistryEcosystem(ecosystem) && version !== '' && version.trim() === version && name.trim() === name
    && resolverFor(ecosystem)?.url(coordinate) !== undefined;
}
