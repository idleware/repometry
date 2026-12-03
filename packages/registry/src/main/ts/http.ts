import { repometryUserAgent } from '@repometry/core/internal/model/network-client.js';

const responseLimit = 16 * 1024 * 1024;
const redirects = 3;

export const requestTimeout = 10_000;

/** Reads one registry document: parsed JSON or text, or undefined when the registry does not know it. */
export type Get = (url: string, format: 'json' | 'text') => Promise<unknown>;

type Attempt = Response | 'timeout' | 'unreachable';

/**
 * GETs with the Repometry User-Agent, one retry after a network error, a timeout or a server error, a
 * per-request timeout, a response size limit, and redirects only within the same origin.
 */
export function registryGet(budget: AbortSignal, timeout = requestTimeout, version?: string): Get {
  const userAgent = repometryUserAgent(version);
  return async (url, format) => {
    const { host } = new URL(url);
    let response = await request(url, budget, timeout, userAgent);
    if (retryable(response) && !budget.aborted) response = await request(url, budget, timeout, userAgent);
    if (budget.aborted && typeof response === 'string') throw new Error('Registry time budget ran out');
    if (response === 'timeout') throw new Error(`${host} did not answer within ${timeout / 1000} s`);
    if (response === 'unreachable') throw new Error('Could not reach ' + host);
    if (response.status === 404 || response.status === 410) {
      await response.body?.cancel().catch(() => {});
      return undefined;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error(host + ' returned HTTP ' + response.status);
    }
    const text = await boundedText(response, host);
    if (format === 'text') return text;
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(host + ' returned malformed data');
    }
  };
}

function retryable(response: Attempt): boolean {
  return typeof response === 'string' || response.status >= 500 || response.status === 429;
}

async function request(url: string, budget: AbortSignal, timeout: number, userAgent: string): Promise<Attempt> {
  let target = new URL(url);
  for (let hop = 0; hop <= redirects; hop++) {
    const limit = AbortSignal.timeout(timeout);
    let response: Response;
    try {
      response = await fetch(target, { headers: { 'user-agent': userAgent, accept: 'application/json, text/xml;q=0.9, */*;q=0.1' },
        redirect: 'manual', signal: AbortSignal.any([budget, limit]) });
    } catch {
      return limit.aborted && !budget.aborted ? 'timeout' : 'unreachable';
    }
    const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
    if (location === null) return response;
    await response.body?.cancel().catch(() => {});
    const next = new URL(location, target);
    if (next.origin !== target.origin) throw new Error(target.host + ' redirected to another host');
    target = next;
  }
  throw new Error(target.host + ' redirected too often');
}

async function boundedText(response: Response, host: string): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  try {
    for (;;) {
      let chunk: Awaited<ReturnType<typeof reader.read>>;
      try {
        chunk = await reader.read();
      } catch {
        throw new Error('Could not read ' + host);
      }
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > responseLimit) {
        await reader.cancel().catch(() => {});
        throw new Error(host + ' sent more than 16 MiB');
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}
