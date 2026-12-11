import { readFile, readdir, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { checkDirectory, ensureDirectory, hasCode } from './directory.js';
import { replaceFile } from './replace-file.js';
import { matchesObjectId, ObjectError, objectPath, storedObjects } from './report-tree.js';
import type { ObjectCache } from './report-tree.js';
import type { ObjectSource } from './report-tree.js';

const objectBatchSize = 128;

/** Content-addressed report objects under `<store>/objects`. Objects are immutable: a valid one is never rewritten. */
export class LocalObjectStore {
  constructor(private readonly directory: string) {}

  source(cache?: ObjectCache): ObjectSource {
    return storedObjects(ids => Promise.all(ids.map(id => this.bytes(id))), cache);
  }

  async verify(ids: readonly string[]): Promise<void> {
    for (let start = 0; start < ids.length; start += objectBatchSize) {
      await Promise.all(ids.slice(start, start + objectBatchSize).map(async id => {
        const bytes = await this.bytes(id);
        if (bytes === undefined) throw new ObjectError(id, 'missing');
        if (!matchesObjectId(id, bytes)) throw new ObjectError(id, 'corrupt');
      }));
    }
  }

  /** Writes each object that is missing or fails its check. */
  async write(objects: ReadonlyMap<string, string>): Promise<void> {
    await ensureDirectory(join(this.directory, 'objects'));
    const directories = new Map<string, Promise<void>>();
    const pending = [...objects];
    for (let start = 0; start < pending.length; start += objectBatchSize) {
      await Promise.all(pending.slice(start, start + objectBatchSize).map(async ([id, text]) => {
        const bytes = Buffer.from(text);
        if (await this.valid(id, bytes)) return;
        const path = join(this.directory, objectPath(id));
        const directory = dirname(path);
        let ready = directories.get(directory);
        if (ready === undefined) {
          ready = ensureDirectory(directory);
          directories.set(directory, ready);
        }
        await ready;
        await replaceFile(directory, basename(path), bytes);
      }));
    }
  }

  async valid(id: string, expected?: Uint8Array): Promise<boolean> {
    const bytes = await this.bytes(id);
    // Both writers already verified the content ID. Equal bytes need no second hash.
    return bytes !== undefined && ((expected !== undefined && bytes.equals(expected)) || matchesObjectId(id, bytes));
  }

  async bytes(id: string): Promise<Buffer | undefined> {
    try {
      return await readFile(join(this.directory, objectPath(id)));
    } catch (error) {
      if (hasCode(error, 'ENOENT')) return undefined;
      throw error;
    }
  }

  async ids(): Promise<readonly string[]> {
    const root = join(this.directory, 'objects');
    try {
      await checkDirectory(root);
    } catch (error) {
      if (hasCode(error, 'ENOENT')) return [];
      throw error;
    }
    const ids: string[] = [];
    for (const fanout of await readdir(root)) {
      if (!/^[a-f0-9]{2}$/.test(fanout)) continue;
      for (const name of await readdir(join(root, fanout))) {
        const match = /^([a-f0-9]{32}-[a-f0-9]{8})\.json$/.exec(name);
        if (match?.[1]) ids.push(match[1]);
      }
    }
    return ids;
  }

  async remove(id: string): Promise<void> {
    await rm(join(this.directory, objectPath(id)), { force: true });
  }
}
