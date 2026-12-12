import { digest } from '@repometry/core/internal/model/snapshot.js';

export type Row = Readonly<Record<string, unknown>>;

/** Reads parsed objects in the order of `ids`. Versioned reports request content verification. */
export interface ObjectSource {
  read(ids: readonly string[], verify?: boolean): Promise<readonly unknown[]>;
  rowsWithPath?(rows: readonly Row[], path: string): readonly Row[];
}

const idPattern = /^[a-f0-9]{32}-[a-f0-9]{8}$/;

export function objectId(value: string | Uint8Array): string {
  return digest(value).slice(0, 32);
}

/**
 * An object's name: the ID of its content, then a hint from the path it describes. Objects stay plain JSON, so Git
 * compresses them and stores a new version as a small difference from the last. Git finds the last version by the
 * end of the file name and by its folder, so every version of one path's object ends alike and shares a folder.
 */
export function objectName(text: string, path: string): string {
  return `${objectId(text)}-${digest(path).slice(0, 8)}`;
}

export function objectPath(id: string): string {
  if (!idPattern.test(id)) throw new Error(`Invalid report object ID: ${id}`);
  return `objects/${objectBucket(id)}/${id}.json`;
}

export function objectBucket(id: string): string {
  return id.slice(33, 35);
}

export class ObjectError extends Error {
  constructor(readonly id: string, readonly reason: 'missing' | 'corrupt') {
    super(`Report object ${id} is ${reason}. Run repometry store check --repair, or analyze the commit again.`);
  }
}

/** An object ID ends with a path hint. Compare only the content hash. */
export function matchesObjectId(id: string, value: string | Uint8Array): boolean {
  return objectId(value) === id.slice(0, 32);
}

/** Reads an object and checks its content against its ID. */
export function objectText(id: string, bytes: Uint8Array | undefined): string {
  return present(id, bytes, true);
}

function present(id: string, bytes: Uint8Array | undefined, verify = false): string {
  if (bytes === undefined) throw new ObjectError(id, 'missing');
  if (verify && !matchesObjectId(id, bytes)) throw new ObjectError(id, 'corrupt');
  return (Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)).toString('utf8');
}

function parsed(id: string, text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new ObjectError(id, 'corrupt');
  }
}

interface CachedObject {
  readonly text: string;
  readonly value: unknown;
  readonly verified: boolean;
}

/** Object texts read recently, up to `limit` characters; the oldest go first. Objects never change, so any reader may share it. */
export class ObjectCache {
  private readonly entries = new Map<string, CachedObject>();
  private size = 0;

  constructor(private readonly limit = 64 * 1024 * 1024, readonly shareParsed = false) {}

  clear(): void {
    this.entries.clear();
    this.size = 0;
  }

  get(id: string) {
    return this.entries.get(id);
  }

  set(id: string, entry: CachedObject): void {
    const previous = this.entries.get(id);
    if (previous !== undefined) {
      if (previous.verified || !entry.verified) return;
      this.size -= previous.text.length;
    }
    this.entries.set(id, entry);
    this.size += entry.text.length;
    for (const [oldest, entry] of this.entries) {
      if (this.size <= this.limit) break;
      this.entries.delete(oldest);
      this.size -= entry.text.length;
    }
  }
}

function cachedEntries(ids: readonly string[], cache: ObjectCache, verify: boolean) {
  const entries = new Map<string, CachedObject | undefined>();
  const missing: string[] = [];
  for (const id of ids) {
    if (entries.has(id)) continue;
    const cached = cache.get(id);
    const entry = verify && !cached?.verified ? undefined : cached;
    entries.set(id, entry);
    if (entry === undefined) missing.push(id);
  }
  return { entries, missing };
}

/**
 * An object source over stored bytes. Version 1 hashes the rebuilt report. Version 2 verifies the referenced objects.
 * Values are shared only in a read-only export session.
 */
export function storedObjects(load: (ids: readonly string[]) => Promise<readonly (Uint8Array | undefined)[]>,
  cache = new ObjectCache(0)): ObjectSource {
  const projected = cache.shareParsed ? new WeakMap<readonly Row[], { readonly path: string; readonly rows: readonly Row[] }>() : undefined;
  return {
    ...(projected === undefined ? {} : { rowsWithPath(rows, path) {
      const existing = projected.get(rows);
      if (existing?.path === path) return existing.rows;
      const expanded = rows.map(row => ({ ...row, path }));
      projected.set(rows, { path, rows: expanded });
      return expanded;
    } }),
    async read(ids, verify = false) {
      const { entries, missing } = cachedEntries(ids, cache, verify);
      if (missing.length) {
        const bytes = await load(missing);
        for (const [position, id] of missing.entries()) {
          const text = present(id, bytes[position], verify);
          entries.set(id, { text, value: cache.shareParsed ? parsed(id, text) : undefined, verified: verify });
        }
      }
      const values = ids.map(id => {
        const entry = entries.get(id)!;
        // Ordinary readers may edit the parsed values, so each occurrence needs its own copy.
        return cache.shareParsed ? entry.value : parsed(id, entry.text);
      });
      // Only texts that parsed are kept, so a damaged object can be read afresh once repaired.
      for (const id of missing) {
        cache.set(id, entries.get(id)!);
      }
      return values;
    },
  };
}
