import { join } from 'node:path';
import { cacheRoot, isRegistryMetadata } from '@repometry/core/internal/dependencies.js';
import type { RegistryMetadata, RegistryRecord } from '@repometry/core/internal/dependencies.js';
import { isRecord, digest } from '@repometry/core/internal/inputs.js';
import { MetadataCache } from './cache.js';
import type { Answer, Key } from './cache.js';
import type { Get } from './http.js';
import type { RegistryMirrors } from './mirrors.js';
import { resolverFor } from './resolvers.js';
import type { Coordinate, Resolver } from './resolvers.js';

export type Lookup = Key & { readonly coordinate: Coordinate };

/**
 * Shares answers within one invocation, across the commits of a range, including requests in flight. Failures are not
 * kept, so a later commit asks again. Below it, the machine-wide cache shares answers between runs and repositories.
 */
export class RegistrySession {
  private readonly answers = new Map<string, Promise<Answer>>();

  constructor(private readonly directory: () => string = () => join(cacheRoot(), 'registry'),
    private readonly mirrors: RegistryMirrors = new Map()) {}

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
    const mirror = this.mirrors.get(ecosystem);
    const directory = mirror === undefined ? this.directory() : join(this.directory(), 'mirrors', digest(mirror.href));
    const cache = new MetadataCache(directory);
    const cached = await cache.read(key, now());
    if (cached !== undefined) return cached;
    const resolver = resolverFor(ecosystem);
    if (resolver === undefined) throw new Error('No registry resolver for ' + ecosystem);
    const metadata = await fetchMetadata(resolver, coordinate, get, mirror);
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
export async function fetchMetadata(resolver: Resolver, coordinate: Coordinate, get: Get, mirror?: URL): Promise<RegistryMetadata | undefined> {
  const official = resolver.url(coordinate);
  if (official === undefined) throw new Error('The registry cannot name ' + coordinate.name);
  const url = mirror === undefined ? official : new URL(new URL(official).pathname.slice(1), mirror).href;
  const host = new URL(url).host;
  const first = await get(url, resolver.text ? 'text' : 'json');
  if (first === undefined) return undefined;
  let body: unknown = resolver.text ? { text: first } : first;
  if (!isRecord(body)) throw malformed(host);
  const next = resolver.follow?.(body);
  if (next !== undefined) {
    if (!sameOrigin(next, url)) throw malformed(host);
    body = await get(next, 'json');
    if (body === undefined) return undefined;
    if (!isRecord(body)) throw malformed(host);
  }
  return extractMetadata(resolver, coordinate, body, host);
}

function extractMetadata(resolver: Resolver, coordinate: Coordinate, body: Record<string, unknown>, host: string): RegistryMetadata | undefined {
  let metadata: RegistryMetadata | undefined;
  try {
    metadata = resolver.extract(body, coordinate);
  } catch {
    throw malformed(host);
  }
  if (metadata === undefined) return undefined;
  // Keep the order of fields stable, so equal records serialize equally.
  const { license, authors, publishedAt } = metadata;
  const clean = { ...license === undefined ? {} : { license }, ...authors === undefined ? {} : { authors },
    ...publishedAt === undefined ? {} : { publishedAt } };
  if (!isRegistryMetadata(clean)) throw malformed(host);
  return clean;
}

function malformed(host: string): Error {
  return new Error(host + ' returned malformed data');
}

function sameOrigin(url: string, base: string): boolean {
  try {
    return new URL(url).origin === new URL(base).origin;
  } catch {
    return false;
  }
}
