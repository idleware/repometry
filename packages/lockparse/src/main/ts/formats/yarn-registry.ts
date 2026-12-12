import { posix } from 'node:path';
import type { LockInput, LockPackage, YarnRegistryOrigin } from '../model.js';
import { readYamlDocuments } from './pnpm-yaml.js';
import type { YamlValue } from './pnpm-yaml.js';
import { configuredMirror, registryHost } from './public-registry.js';

const yarnRegistry = 'https://registry.yarnpkg.com';
const publicHosts = ['registry.yarnpkg.com', 'registry.npmjs.org'];

type RegistryOrigin = Pick<LockPackage, 'publicRegistry' | 'mirrorRegistry' | 'registryOrigin'>;

interface Settings {
  registry: YamlValue;
  evidence: YarnRegistryOrigin;
  readonly scopes: Map<string, YamlValue>;
}

/** Fold one `.yarnrc.yml` into the settings; false when it is no evidence of the registry. */
function readConfig(settings: Settings, text: string): boolean {
  try {
    const documents = readYamlDocuments(text);
    if (documents.length > 1) return false;
    const config = documents[0]?.root;
    if (config?.has('npmRegistryServer')) {
      settings.registry = config.get('npmRegistryServer')!;
      settings.evidence = '.yarnrc.yml';
    }
    const scopeSettings = config?.get('npmScopes');
    if (scopeSettings === undefined) return true;
    if (!(scopeSettings instanceof Map)) return false;
    for (const [scope, scoped] of scopeSettings) {
      if (!(scoped instanceof Map)) settings.scopes.set(scope, null);
      else if (scoped.has('npmRegistryServer')) settings.scopes.set(scope, scoped.get('npmRegistryServer')!);
    }
    return true;
  } catch {
    // An unreadable or ambiguous configuration is not evidence that the default is public.
    return false;
  }
}

function registryLookup({ registry, evidence, scopes }: Settings, detectPublicRegistry: boolean | undefined, mirror: string | undefined) {
  return (name: string): RegistryOrigin | undefined => {
    const scope = /^@([^/]+)\//.exec(name)?.[1];
    const scoped = scope !== undefined && scopes.has(scope);
    const url = scoped ? scopes.get(scope) : registry;
    if (typeof url !== 'string' || url.includes('${')) return undefined;
    const registryOrigin = scoped ? '.yarnrc.yml' : evidence;
    if (detectPublicRegistry && publicHosts.some(host => registryHost(url, host))) return { publicRegistry: true, registryOrigin };
    return registryOrigin === '.yarnrc.yml' && configuredMirror(url, mirror) ? { mirrorRegistry: true, registryOrigin } : undefined;
  };
}

/** Resolve only the registry settings present in the repository snapshot. */
export function yarnRegistryFor({ path, manifests, unavailableManifests, detectPublicRegistry, registryMirrors }: LockInput) {
  const directories = posix.dirname(path).split('/').filter(part => part && part !== '.');
  const configs = ['.yarnrc.yml', ...directories.map((_, index) => directories.slice(0, index + 1).join('/') + '/.yarnrc.yml')];
  const unavailable = new Set(unavailableManifests);
  const settings: Settings = { registry: yarnRegistry, evidence: 'yarn default', scopes: new Map() };
  for (const filename of configs) {
    if (unavailable.has(filename)) return undefined;
    if (!manifests || !Object.hasOwn(manifests, filename)) continue;
    if (!readConfig(settings, manifests[filename]!)) return undefined;
  }
  return registryLookup(settings, detectPublicRegistry, registryMirrors?.npm);
}
