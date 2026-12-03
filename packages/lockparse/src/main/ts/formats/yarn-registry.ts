import { posix } from 'node:path';
import type { LockInput, LockPackage, YarnRegistryOrigin } from '../model.js';
import { readYamlDocuments } from './pnpm-yaml.js';
import type { YamlValue } from './pnpm-yaml.js';
import { configuredMirror, registryHost } from './public-registry.js';

const yarnRegistry = 'https://registry.yarnpkg.com';
const publicHosts = ['registry.yarnpkg.com', 'registry.npmjs.org'];

/** Resolve only the registry settings present in the repository snapshot. */
export function yarnRegistryFor({ path, manifests, unavailableManifests, detectPublicRegistry, registryMirrors }: LockInput) {
  const directories = posix.dirname(path).split('/').filter(part => part && part !== '.');
  const configs = ['.yarnrc.yml', ...directories.map((_, index) => directories.slice(0, index + 1).join('/') + '/.yarnrc.yml')];
  const unavailable = new Set(unavailableManifests);
  let registry: YamlValue = yarnRegistry;
  let evidence: YarnRegistryOrigin = 'yarn default';
  const scopes = new Map<string, YamlValue>();
  for (const filename of configs) {
    if (unavailable.has(filename)) return undefined;
    if (!manifests || !Object.hasOwn(manifests, filename)) continue;
    try {
      const documents = readYamlDocuments(manifests[filename]!);
      if (documents.length > 1) return undefined;
      const config = documents[0]?.root;
      if (!config) continue;
      if (config.has('npmRegistryServer')) {
        registry = config.get('npmRegistryServer')!;
        evidence = '.yarnrc.yml';
      }
      const scopeSettings = config.get('npmScopes');
      if (scopeSettings === undefined) continue;
      if (!(scopeSettings instanceof Map)) return undefined;
      for (const [scope, settings] of scopeSettings) {
        if (!(settings instanceof Map)) scopes.set(scope, null);
        else if (settings.has('npmRegistryServer')) scopes.set(scope, settings.get('npmRegistryServer')!);
      }
    } catch {
      // An unreadable or ambiguous configuration is not evidence that the default is public.
      return undefined;
    }
  }
  return (name: string): Pick<LockPackage, 'publicRegistry' | 'mirrorRegistry' | 'registryOrigin'> | undefined => {
    const scope = /^@([^/]+)\//.exec(name)?.[1];
    const scoped = scope !== undefined && scopes.has(scope);
    const url = scoped ? scopes.get(scope) : registry;
    if (typeof url !== 'string' || url.includes('${')) return undefined;
    const registryOrigin = scoped ? '.yarnrc.yml' : evidence;
    if (detectPublicRegistry && publicHosts.some(host => registryHost(url, host))) return { publicRegistry: true, registryOrigin };
    return registryOrigin === '.yarnrc.yml' && configuredMirror(url, registryMirrors?.npm)
      ? { mirrorRegistry: true, registryOrigin } : undefined;
  };
}
