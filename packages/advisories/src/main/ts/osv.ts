import { advisoryDate, advisoryId } from '@repometry/core/internal/model/dependency-advisory.js';
import type { AdvisoryReference } from '@repometry/core/internal/model/dependency-advisory.js';
import { networkBase, repometryUserAgent } from '@repometry/core/internal/model/network-client.js';
import { isRecord } from '@repometry/core/internal/model/plugin-data.js';

export const osvBatchSize = 1000;
export const osvRequestTimeout = 10_000;
const responseLimit = 32 * 1024 * 1024;

interface Query {
  readonly purl: string;
  readonly token?: string;
}

interface Page {
  readonly references: readonly AdvisoryReference[];
  readonly next?: string;
}

function parsePage(value: unknown): Page {
  if (!isRecord(value)) throw new Error('OSV returned an invalid query result');
  const { vulns = [], next_page_token: next } = value;
  if (!Array.isArray(vulns) || (next !== undefined && typeof next !== 'string')) {
    throw new Error('OSV returned an invalid query page');
  }
  const references = vulns.map(item => {
    if (!isRecord(item) || !advisoryId(item.id) || !advisoryDate(item.modified)) {
      throw new Error('OSV returned an invalid advisory reference');
    }
    return { id: item.id, modified: item.modified };
  });
  return { references, ...(next ? { next } : {}) };
}

export class OsvClient {
  private readonly base: URL;
  private readonly userAgent: string;

  constructor(origin = 'https://api.osv.dev', version?: string) {
    this.base = networkBase(origin);
    this.userAgent = repometryUserAgent(version);
  }

  async query(purls: readonly string[], signal: AbortSignal): Promise<ReadonlyMap<string, readonly AdvisoryReference[]>> {
    const results = new Map<string, readonly AdvisoryReference[]>();
    const distinct = [...new Set(purls)];
    for (let start = 0; start < distinct.length; start += osvBatchSize) {
      await this.queryBatch(distinct.slice(start, start + osvBatchSize), results, signal);
    }
    return results;
  }

  advisory(id: string, signal: AbortSignal): Promise<unknown> {
    if (!advisoryId(id)) throw new Error('Invalid OSV advisory ID');
    return this.read('v1/vulns/' + encodeURIComponent(id), { method: 'GET' }, signal);
  }

  private async queryBatch(purls: readonly string[], results: Map<string, readonly AdvisoryReference[]>, signal: AbortSignal): Promise<void> {
    const collected = new Map(purls.map(purl => [purl, new Map<string, AdvisoryReference>()]));
    const pages = new Map(purls.map(purl => [purl, new Set<string>()]));
    let pending: Query[] = purls.map(purl => ({ purl }));
    while (pending.length > 0) {
      const body = JSON.stringify({ queries: pending.map(({ purl, token }) => ({
        package: { purl }, ...(token === undefined ? {} : { page_token: token }),
      })) });
      const reply = await this.read('v1/querybatch', { method: 'POST', headers: { 'content-type': 'application/json' }, body }, signal);
      if (!isRecord(reply) || !Array.isArray(reply.results) || reply.results.length !== pending.length) {
        throw new Error('OSV returned a different number of results than queried packages');
      }
      const batch = reply.results;
      pending = pending.flatMap(({ purl }, index) => {
        const { references, next } = parsePage(batch[index]);
        const matches = collected.get(purl)!;
        for (const reference of references) {
          const previous = matches.get(reference.id);
          if (!previous || Date.parse(reference.modified) > Date.parse(previous.modified)) matches.set(reference.id, reference);
        }
        if (next === undefined) return [];
        const seen = pages.get(purl)!;
        if (seen.has(next)) throw new Error('OSV repeated a pagination token');
        seen.add(next);
        return [{ purl, token: next }];
      });
    }
    for (const [purl, matches] of collected) results.set(purl, [...matches.values()]);
  }

  private async read(path: string, request: RequestInit, signal: AbortSignal): Promise<unknown> {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(osvRequestTimeout)]);
    const headers = new Headers(request.headers);
    headers.set('user-agent', this.userAgent);
    let response: Response;
    try {
      response = await fetch(new URL(path, this.base), { ...request, headers, signal: deadline, redirect: 'error' });
    } catch {
      throw new Error(deadline.aborted ? 'OSV check timed out' : 'Could not reach OSV');
    }
    if (!response.ok) throw new Error('OSV returned HTTP ' + response.status);
    try {
      return JSON.parse(new TextDecoder().decode(await boundedBytes(response, responseLimit, 'OSV response exceeds 32 MiB')));
    } catch (error) {
      if (error instanceof ResponseTooLarge) throw error;
      throw new Error(deadline.aborted ? 'OSV check timed out' : 'OSV returned invalid JSON');
    }
  }
}

export class ResponseTooLarge extends Error {}

/** Reads a response body, cancelling it once it passes `limit` bytes. */
export async function boundedBytes(response: Response, limit: number, message: string): Promise<Buffer> {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) {
        await reader.cancel().catch(() => {});
        throw new ResponseTooLarge(message);
      }
      parts.push(value);
    }
    return Buffer.concat(parts, bytes);
  } finally {
    reader.releaseLock();
  }
}
