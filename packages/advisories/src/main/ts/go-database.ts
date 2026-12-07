import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cacheRoot } from '@repometry/core/internal/model/cache-root.js';
import { advisoryDate, advisoryId } from '@repometry/core/internal/model/dependency-advisory.js';
import type { AdvisoryRecord } from '@repometry/core/internal/model/dependency-advisory.js';
import { repometryUserAgent } from '@repometry/core/internal/model/network-client.js';
import { isRecord } from '@repometry/core/internal/model/plugin-data.js';
import { digest } from '@repometry/core/internal/model/snapshot.js';
import { affects } from './go-versions.js';
import { boundedBytes, ResponseTooLarge } from './osv.js';
import { trimAdvisory } from './record.js';
import { zipEntries } from './zip.js';
import type { ZipEntry } from './zip.js';

export const goDatabaseUrl = 'https://osv-vulnerabilities.storage.googleapis.com/Go/all.zip';
export const goDatabaseTimeout = 60_000;
const mebibyte = 1024 * 1024;

export interface GoDatabaseOptions {
  /** The export's zip. */
  readonly url?: string;
  /** The cache directory, absolute. */
  readonly cacheDir?: string;
  /** How long a downloaded copy is used without any request. */
  readonly maxAgeMinutes?: number;
  /** The download limit. The unpacked export may be four times larger. */
  readonly maxSizeMiB?: number;
  readonly version?: string;
  readonly now?: () => number;
  /** Receives the line that announces a full download. */
  readonly notify?: (message: string) => void;
}

interface Meta {
  readonly digest: string;
  readonly fetchedAt: string;
  readonly etag?: string;
  readonly lastModified?: string;
}

interface Copy {
  readonly meta: Meta;
  readonly bytes: Buffer;
}

interface Advisory {
  readonly rows: readonly Record<string, unknown>[];
  readonly entry: ZipEntry;
}

const invalid = () => new Error('OSV returned an invalid Go database');

/** The Go advisories of one downloaded export, by module path. Records are read again only when they match. */
export class GoIndex {
  private readonly records = new Map<ZipEntry, AdvisoryRecord>();

  constructor(private readonly modules: ReadonlyMap<string, readonly Advisory[]>) {}

  /** Matches a module version, given as go.mod writes it. `undecided` reports an advisory whose ranges cannot be read. */
  match(module: string, version: string): { readonly advisories: readonly AdvisoryRecord[]; readonly undecided: boolean } {
    const advisories: AdvisoryRecord[] = [];
    let undecided = false;
    for (const { rows, entry } of this.modules.get(module) ?? []) {
      const results = rows.map(row => affects(row, version.replace(/^v/, '')));
      if (results.includes(true)) advisories.push(this.record(entry));
      else if (results.includes(undefined)) undecided = true;
    }
    return { advisories, undecided };
  }

  private record(entry: ZipEntry): AdvisoryRecord {
    let record = this.records.get(entry);
    if (record === undefined) {
      const value = JSON.parse(entry.read().toString('utf8'));
      record = trimAdvisory(value.id, value);
      this.records.set(entry, record);
    }
    return record;
  }
}

export function indexGoDatabase(bytes: Buffer, unpackedLimit = 256 * mebibyte): GoIndex {
  const modules = new Map<string, Advisory[]>();
  for (const entry of zipEntries(bytes, unpackedLimit, name => name.endsWith('.json'))) {
    const value: unknown = JSON.parse(entry.read().toString('utf8'));
    if (!isRecord(value) || !advisoryId(value.id) || !advisoryDate(value.modified)) throw invalid();
    if (advisoryDate(value.withdrawn) || !Array.isArray(value.affected)) continue;
    const rows = new Map<string, Record<string, unknown>[]>();
    for (const row of value.affected) {
      if (!isRecord(row) || !isRecord(row.package) || row.package.ecosystem !== 'Go' || typeof row.package.name !== 'string') continue;
      rows.set(row.package.name, [...rows.get(row.package.name) ?? [], { ranges: row.ranges, versions: row.versions }]);
    }
    for (const [module, list] of rows) modules.set(module, [...modules.get(module) ?? [], { rows: list, entry }]);
  }
  return new GoIndex(modules);
}

/**
 * OSV's whole Go export, downloaded to the machine cache, so Go modules are matched without sending their paths. A copy
 * is used for `maxAgeMinutes` and then revalidated with a conditional request. One instance reads the export once.
 */
export class GoDatabase {
  private readonly url: URL;
  private readonly userAgent: string;
  private readonly directory: string;
  private readonly maxAge: number;
  private readonly maxSize: number;
  private readonly now: () => number;
  private readonly notify: (message: string) => void;
  private current?: GoIndex;
  private loading?: Promise<GoIndex>;

  constructor({ url = goDatabaseUrl, cacheDir = join(cacheRoot(), 'advisories'), maxAgeMinutes = 60, maxSizeMiB = 64, version,
    now = Date.now, notify = message => { process.stderr.write(message + '\n'); } }: GoDatabaseOptions = {}) {
    this.url = databaseUrl(url);
    this.userAgent = repometryUserAgent(version);
    this.directory = url === goDatabaseUrl ? join(cacheDir, 'Go') : join(cacheDir, 'mirrors', digest(this.url.href), 'Go');
    this.maxAge = maxAgeMinutes * 60_000;
    this.maxSize = maxSizeMiB;
    this.now = now;
    this.notify = notify;
  }

  index(signal: AbortSignal): Promise<GoIndex> {
    if (this.current !== undefined) return Promise.resolve(this.current);
    this.loading ??= this.load(signal).finally(() => { this.loading = undefined; });
    return this.loading;
  }

  private async load(signal: AbortSignal): Promise<GoIndex> {
    const cached = await readCopy(this.directory);
    const copy = cached !== undefined && this.fresh(cached.meta) ? cached : await this.download(cached, signal);
    let index: GoIndex;
    try {
      index = indexGoDatabase(copy.bytes, 4 * this.maxSize * mebibyte);
    } catch {
      throw invalid();
    }
    if (copy !== cached) await writeCopy(this.directory, copy, copy.bytes !== cached?.bytes);
    this.current = index;
    return index;
  }

  private fresh({ fetchedAt }: Meta): boolean {
    const age = this.now() - Date.parse(fetchedAt);
    return age >= 0 && age < this.maxAge;
  }

  private async download(cached: Copy | undefined, signal: AbortSignal): Promise<Copy> {
    const headers = new Headers({ 'user-agent': this.userAgent });
    if (cached?.meta.etag !== undefined) headers.set('if-none-match', cached.meta.etag);
    if (cached?.meta.lastModified !== undefined) headers.set('if-modified-since', cached.meta.lastModified);
    let response: Response;
    try {
      response = await fetch(this.url, { headers, signal, redirect: 'error' });
    } catch {
      throw new Error('Could not download OSV\'s Go database');
    }
    const fetchedAt = new Date(this.now()).toISOString();
    const reply = response.headers;
    if (response.status === 304 && cached !== undefined) {
      await response.body?.cancel().catch(() => {});
      return { bytes: cached.bytes, meta: { ...cached.meta, ...validators(reply), fetchedAt } };
    }
    if (!response.ok) throw new Error('OSV\'s Go database returned HTTP ' + response.status);
    const size = /^\d+$/.test(reply.get('content-length') ?? '') ? ` (${(Number(reply.get('content-length')) / 1e6).toFixed(1)} MB)` : '';
    this.notify(`Downloading OSV's Go database from ${this.url.host}${size}`);
    let bytes: Buffer;
    try {
      bytes = await boundedBytes(response, this.maxSize * mebibyte, `OSV's Go database exceeds ${this.maxSize} MiB`);
    } catch (error) {
      if (error instanceof ResponseTooLarge) throw error;
      throw new Error('Could not download OSV\'s Go database');
    }
    return { bytes, meta: { digest: digest(bytes), fetchedAt, ...validators(reply) } };
  }
}

/** An HTTPS URL, or HTTP on this machine, without credentials, query or fragment: the rule for the OSV API's base too. */
function databaseUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Expected an HTTPS URL for OSV\'s Go database');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))
    || url.username || url.password || url.href.includes('?') || url.href.includes('#')) {
    throw new Error('Expected an HTTPS URL for OSV\'s Go database without credentials, query or fragment');
  }
  return url;
}

function validators(headers: Headers): { etag?: string; lastModified?: string } {
  const etag = headers.get('etag');
  const lastModified = headers.get('last-modified');
  return { ...etag === null ? {} : { etag }, ...lastModified === null ? {} : { lastModified } };
}

function isMeta(value: unknown): value is Meta {
  return isRecord(value) && typeof value.digest === 'string' && advisoryDate(value.fetchedAt)
    && (value.etag === undefined || typeof value.etag === 'string')
    && (value.lastModified === undefined || typeof value.lastModified === 'string');
}

/** The cached copy, or undefined when it is missing or its bytes are not the ones its metadata names. */
async function readCopy(directory: string): Promise<Copy | undefined> {
  try {
    const meta: unknown = JSON.parse(await readFile(join(directory, 'all.json'), 'utf8'));
    if (!isMeta(meta)) return undefined;
    const bytes = await readFile(join(directory, 'all.zip'));
    return digest(bytes) === meta.digest ? { meta, bytes } : undefined;
  } catch {
    return undefined;
  }
}

async function writeCopy(directory: string, { meta, bytes }: Copy, changed: boolean): Promise<void> {
  try {
    await mkdir(directory, { recursive: true });
    if (changed) await writeAtomic(join(directory, 'all.zip'), bytes);
    await writeAtomic(join(directory, 'all.json'), JSON.stringify(meta) + '\n');
  } catch {
    // The cache only saves downloads. A run that cannot write it still has the export it read.
  }
}

async function writeAtomic(path: string, data: Buffer | string): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, data, { flag: 'wx' });
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}
