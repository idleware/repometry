import type { LicenseEvidenceFile } from '@repometry/core/internal/model/license-evidence.js';

const recognised = new Set(['uv.lock', 'Gemfile.lock', 'pubspec.lock', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock']);
const utf8 = new TextDecoder('utf-8', { fatal: true });

export async function publicRegistryOrigins(files: readonly LicenseEvidenceFile[]): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
  const origins = new Map<string, ReadonlySet<string>>();
  for (const { path, bytes, companions, unavailableCompanions, format } of files) {
    if (format !== undefined || !recognised.has(path.slice(path.lastIndexOf('/') + 1))) continue;
    try {
      const { parse } = await import('@repometry/lockparse');
      const manifests = companions && Object.fromEntries(companions.map(file => [file.path, utf8.decode(file.bytes)]));
      const graph = parse({ path, text: utf8.decode(bytes), manifests, unavailableManifests: unavailableCompanions, detectPublicRegistry: true });
      if (!('error' in graph)) {
        origins.set(path, new Set(graph.packages.filter(row => row.source === 'registry' && row.publicRegistry).map(({ id }) => id)));
      }
    } catch {
      // The dependency reader records malformed inputs. They supply no evidence of a registry here.
    }
  }
  return origins;
}
