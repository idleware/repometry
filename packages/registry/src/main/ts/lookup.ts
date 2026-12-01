import { join } from 'node:path';
import { cacheRoot } from '@repometry/core/internal/model/cache-root.js';
import { isRegistryMetadata } from '@repometry/core/internal/model/dependency-registry.js';
import type { RegistryMetadata, RegistryRecord } from '@repometry/core/internal/model/dependency-registry.js';
import { isRecord } from '@repometry/core/internal/model/plugin-data.js';
import { MetadataCache } from './cache.js';
import type { Answer, Key } from './cache.js';
import type { Get } from './http.js';
import { resolvers } from './resolvers.js';
import type { Coordinate, Resolver } from './resolvers.js';

export type Lookup = Key & { readonly coordinate: Coordinate };

/**
 * Shares answers within one invocation, across the commits of a range, including requests in flight. Failures are not
 * kept, so a later commit asks again. Below it, the machine-wide cache shares answers between runs and repositories.
 */
export class RegistrySession {
  private readonly answers = new Map<string, Promise<Answer>>();

  constructor(private readonly directory: () => string = () => join(cacheRoot(), 'registry')) {}

  lookup(key: Lookup, get: Get, now: () => number = Date.now): Promise<Answer> {
    const id = JSON.stringify([key.ecosystem, key.name, key.version]);
    const known = this.answers.get(id);
    if (known !== undefined) return known;
    const answer = this.resolve(key, get, now).catch(error => {
      this.answers.delete(id);
      throw error;
    });
    this.answers.set(id, answer);
    return answer;
  }

  private async resolve({ ecosystem, name, version, coordinate }: Lookup, get: Get, now: () => number): Promise<Answer> {
    const key = { ecosystem, name, version };
    const cache = new MetadataCache(this.directory());
    const cached = await cache.read(key, now());
    if (cached !== undefined) return cached;
    const metadata = await fetchMetadata(resolvers[key.ecosystem], coordinate, get);
    const fetchedAt = new Date(now()).toISOString();
    if (metadata === undefined) {
      await cache.write({ ...key, fetchedAt, notFound: true });
      return { notFound: true };
    }
    const record: RegistryRecord = { ...key, ...metadata, fetchedAt };
    await cache.write(record);
    return { record };
  }
}

/** Reads one version's metadata: undefined when the registry does not know it; an error for a failed or malformed answer. */
export async function fetchMetadata(resolver: Resolver, coordinate: Coordinate, get: Get): Promise<RegistryMetadata | undefined> {
  const url = resolver.url(coordinate);
  if (url === undefined) throw new Error('The registry cannot name ' + coordinate.name);
  const host = new URL(url).host;
  const malformed = () => new Error(host + ' returned malformed data');
  const first = await get(url, resolver.text ? 'text' : 'json');
  if (first === undefined) return undefined;
  let body: unknown = resolver.text ? { text: first } : first;
  if (!isRecord(body)) throw malformed();
  const next = resolver.follow?.(body);
  if (next !== undefined) {
    if (!sameOrigin(next, url)) throw malformed();
    body = await get(next, 'json');
    if (body === undefined) return undefined;
    if (!isRecord(body)) throw malformed();
  }
  let metadata: RegistryMetadata | undefined;
  try {
    metadata = resolver.extract(body, coordinate);
  } catch {
    throw malformed();
  }
  if (metadata === undefined) return undefined;
  // Keep the order of fields stable, so equal records serialize equally.
  const { license, authors, publishedAt } = metadata;
  const clean = { ...license === undefined ? {} : { license }, ...authors === undefined ? {} : { authors },
    ...publishedAt === undefined ? {} : { publishedAt } };
  if (!isRegistryMetadata(clean)) throw malformed();
  return clean;
}

function sameOrigin(url: string, base: string): boolean {
  try {
    return new URL(url).origin === new URL(base).origin;
  } catch {
    return false;
  }
}
