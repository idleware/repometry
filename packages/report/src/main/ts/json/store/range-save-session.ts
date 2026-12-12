import { AsyncLocalStorage } from 'node:async_hooks';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { hasCode } from './directory.js';
import { objectBucket } from './report-objects.js';
import type { ObjectsByPath } from './report-tree.js';
import type { PreviousRuns } from './saved-measurements.js';

export interface PreviousSave {
  readonly directory: string;
  readonly buckets: ReadonlyMap<string, string>;
  readonly ids: ReadonlySet<string>;
  readonly runs?: PreviousRuns;
  readonly definitions: string;
  readonly objects?: ObjectsByPath;
}

interface SaveSession {
  previous?: PreviousSave;
}

export const savingRange = new AsyncLocalStorage<SaveSession>();

/** A range worker remembers the immutable objects it just published, for this range only. */
export function rangeSaveSession() {
  const session: SaveSession = {};
  return <T>(save: () => T): T => savingRange.run(session, save);
}

export async function objectBuckets(directory: string, names: Iterable<string>): Promise<ReadonlyMap<string, string>> {
  const root = join(directory, 'objects');
  const buckets = new Map<string, string>();
  await Promise.all([...names].map(async name => {
    try {
      const folder = await lstat(join(root, name), { bigint: true });
      if (folder.isDirectory()) buckets.set(name, `${folder.dev}:${folder.ino}:${folder.mtimeNs}:${folder.ctimeNs}`);
    } catch (error) {
      if (!hasCode(error, 'ENOENT')) throw error;
    }
  }));
  return buckets;
}

export async function missingObjects(directory: string, objects: ReadonlyMap<string, string>, previous: PreviousSave) {
  const buckets = await objectBuckets(directory, previous.buckets.keys());
  const unchanged = new Set<string>();
  for (const [bucket, stamp] of buckets) if (previous.buckets.get(bucket) === stamp) unchanged.add(bucket);
  const toWrite = new Map<string, string>();
  for (const [id, text] of objects) {
    if (!previous.ids.has(id) || !unchanged.has(objectBucket(id))) toWrite.set(id, text);
  }
  return toWrite;
}
