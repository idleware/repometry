import type { RegistryEcosystem } from '@repometry/core/internal/model/dependency-registry.js';
import { networkBase } from '@repometry/core/internal/model/network-client.js';
import { isRecord } from '@repometry/core/internal/model/plugin-data.js';
import { resolvers } from './resolvers.js';
import type { RegistryKind } from './resolvers.js';

export const mirrorSchema = { type: 'object', additionalProperties: false,
  properties: Object.fromEntries(Object.keys(resolvers).map(kind => [kind, { type: 'string', minLength: 1 }])) };

export type RegistryMirrors = ReadonlyMap<RegistryEcosystem, URL>;

export function registryMirrors(options: unknown): RegistryMirrors {
  const values = new Map<RegistryEcosystem, URL>();
  if (options === undefined) return values;
  if (!isRecord(options)) throw new Error('Registry mirrors must be an object with a base URL for each ecosystem');
  for (const [kind, value] of Object.entries(options)) {
    if (!Object.hasOwn(resolvers, kind) || typeof value !== 'string') throw new Error('Unsupported registry mirror: ' + kind);
    try {
      values.set(kind as RegistryKind, networkBase(value));
    } catch (error) {
      throw new Error(`Invalid registry mirror for ${kind}: ${error instanceof Error ? error.message : 'Expected a base URL'}`);
    }
  }
  return values;
}
