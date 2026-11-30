import type { AdvisoryLookup, AdvisoryRecord, AdvisoryReference, AdvisoryStore } from '@repometry/core/internal/model/dependency-advisory.js';

type QueryMatches = readonly (readonly [string, readonly AdvisoryReference[]])[];
type Request = { readonly action: 'query'; readonly purls: readonly string[] }
  | { readonly action: 'record'; readonly ref: AdvisoryReference };
export type AdvisoryRequest = Request & { readonly kind: 'advisory-request'; readonly id: number };
export type AdvisoryResponse = { readonly kind: 'advisory-response'; readonly id: number;
  readonly result: QueryMatches | AdvisoryRecord } | { readonly kind: 'advisory-response'; readonly id: number; readonly error: string };

/** The parent owns the lookup and store, so parallel workers share the same upstream requests. */
export async function answerAdvisoryRequest({ id, ...request }: AdvisoryRequest, lookup: AdvisoryLookup,
  store: AdvisoryStore): Promise<AdvisoryResponse> {
  const signal = AbortSignal.timeout(10_000);
  try {
    const result = request.action === 'query' ? [...await lookup.query(request.purls, signal)] : await lookup.record(request.ref, signal, store);
    return { kind: 'advisory-response', id, result };
  } catch (error) {
    return { kind: 'advisory-response', id, error: error instanceof Error ? error.message : String(error) };
  }
}

export class RangeAdvisoryClient implements AdvisoryLookup {
  private nextId = 0;
  private readonly pending = new Map<number, (message: AdvisoryResponse) => void>();

  constructor(private readonly send: (message: AdvisoryRequest) => Promise<void>) {}

  async query(purls: readonly string[], signal: AbortSignal): Promise<ReadonlyMap<string, readonly AdvisoryReference[]>> {
    return new Map(await this.request({ action: 'query', purls }, signal) as QueryMatches);
  }

  async record(ref: AdvisoryReference, signal: AbortSignal): Promise<AdvisoryRecord> {
    return await this.request({ action: 'record', ref }, signal) as AdvisoryRecord;
  }

  receive(message: AdvisoryResponse): void {
    this.pending.get(message.id)?.(message);
  }

  disconnect(): void {
    for (const [id, receive] of this.pending) receive({ kind: 'advisory-response', id, error: 'Advisory coordinator disconnected' });
  }

  private async request(request: Request, signal: AbortSignal): Promise<QueryMatches | AdvisoryRecord> {
    signal.throwIfAborted();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const finish = (message: AdvisoryResponse) => {
        this.pending.delete(id);
        signal.removeEventListener('abort', abort);
        if ('error' in message) reject(new Error(message.error));
        else resolve(message.result);
      };
      const abort = () => finish({ kind: 'advisory-response', id, error: 'OSV check timed out' });
      this.pending.set(id, finish);
      signal.addEventListener('abort', abort, { once: true });
      void this.send({ ...request, id, kind: 'advisory-request' }).catch(error =>
        finish({ kind: 'advisory-response', id, error: error instanceof Error ? error.message : String(error) }));
    });
  }
}
