import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { promisify } from 'node:util';
import { gzip as zip, gunzip as unzip } from 'node:zlib';
import { digest } from '@repometry/core/internal/model/snapshot.js';

const gzip = promisify(zip);
const gunzip = promisify(unzip);
const entryLimit = 64 * 1024 * 1024;

export async function readFrame(path: string): Promise<Buffer | undefined> {
  try {
    const stats = await lstat(path);
    if (!stats.isFile() || stats.size <= 64 || stats.size > entryLimit) return undefined;
    const frame = await readFile(path);
    const bytes = frame.subarray(64);
    if (frame.toString('ascii', 0, 64) !== digest(bytes)) return undefined;
    return await gunzip(bytes, { maxOutputLength: entryLimit });
  } catch {
    return undefined;
  }
}

export async function saveFrame(path: string, frame: Buffer): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    if (frame.length > entryLimit) return;
    const bytes = await gzip(frame, { level: 1 });
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(temporary, Buffer.concat([Buffer.from(digest(bytes)), bytes]), { flag: 'wx', mode: 0o600 });
    await rename(temporary, path);
  } catch {
    // The cache is disposable. Storage errors must not break report generation.
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}
