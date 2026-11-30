import type { AdvisoryLookup, AdvisoryRecord, AdvisoryReference, AdvisoryStore } from '@repometry/core/internal/model/dependency-advisory.js';
import { OsvClient } from './osv.js';
import { trimAdvisory } from './record.js';

/** Shares successful queries and records within one invocation, including in-flight reads. */
export class AdvisorySession implements AdvisoryLookup {
  private readonly queries = new Map<string, Promise<readonly AdvisoryReference[]>>();
  private readonly records = new Map<string, { readonly modified: number; readonly value: Promise<AdvisoryRecord> }>();

  constructor(private readonly client = new OsvClient()) {}

  async query(purls: readonly string[], signal: AbortSignal): Promise<ReadonlyMap<string, readonly AdvisoryReference[]>> {
    signal.throwIfAborted();
    const distinct = [...new Set(purls)];
    const missing = distinct.filter(purl => !this.queries.has(purl));
    if (missing.length > 0) {
      const response = this.client.query(missing, signal);
      for (const purl of missing) {
        const value = response.then(matches => matches.get(purl) ?? []).catch(error => {
          this.queries.delete(purl);
          throw error;
        });
        this.queries.set(purl, value);
      }
    }
    return new Map(await Promise.all(distinct.map(async purl => [purl, await this.queries.get(purl)!] as const)));
  }

  async record(ref: AdvisoryReference, signal: AbortSignal, store?: AdvisoryStore): Promise<AdvisoryRecord> {
    signal.throwIfAborted();
    const modified = Date.parse(ref.modified);
    const previous = this.records.get(ref.id);
    if (previous !== undefined && previous.modified >= modified) return previous.value;
    const value = this.readRecord(ref, signal, store, previous?.value).catch(error => {
      if (this.records.get(ref.id)?.value === value) this.records.delete(ref.id);
      throw error;
    });
    this.records.set(ref.id, { modified, value });
    return value;
  }

  private async readRecord(ref: AdvisoryReference, signal: AbortSignal, store: AdvisoryStore | undefined,
    earlier: Promise<AdvisoryRecord> | undefined): Promise<AdvisoryRecord> {
    const modified = Date.parse(ref.modified);
    const resolved = await earlier?.catch(() => undefined);
    signal.throwIfAborted();
    if (resolved !== undefined && Date.parse(resolved.modified) >= modified) return resolved;
    const previous = await store?.readAdvisory(ref.id);
    if (previous !== undefined && Date.parse(previous.modified) >= modified) return previous;
    const advisory = trimAdvisory(ref.id, await this.client.advisory(ref.id, signal));
    if (Date.parse(advisory.modified) < modified) throw new Error('OSV returned an outdated advisory record');
    signal.throwIfAborted();
    await store?.writeAdvisory(advisory);
    return advisory;
  }
}
