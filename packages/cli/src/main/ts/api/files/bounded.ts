import { constants as bufferLimits } from 'node:buffer';
import { constants } from 'node:fs';
import type { Stats } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { isAbsolute, relative, sep } from 'node:path';

export class FileLimitError extends Error {
  constructor(path: string, limit: number) {
    super(`File exceeds the ${limit / 1048576} MiB input limit: ${path}`);
  }
}

/** When supplied, root is the checkout’s physical path. */
export async function withRegularFile<T>(path: string, root: string | undefined,
  read: (file: FileHandle, stat: Stats) => Promise<T>): Promise<T> {
  const resolved = root === undefined ? await realpath(path) : path;
  const file = await open(resolved, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error('Expected a regular file: ' + path);
    if (root !== undefined) {
      const inside = relative(root, await realpath(resolved));
      const entry = await lstat(resolved);
      if (inside === '..' || inside.startsWith('..' + sep) || isAbsolute(inside) || !entry.isFile()
        || entry.dev !== stat.dev || entry.ino !== stat.ino) throw new Error('Source file is outside the repository or changed while opening: ' + path);
    }
    return await read(file, stat);
  } finally {
    await file.close();
  }
}

export async function readBoundedFile(path: string, limit: number, root?: string): Promise<Buffer> {
  return withRegularFile(path, root, async (file, stat) => {
    if (stat.size > limit) throw new FileLimitError(path, limit);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of file.createReadStream({ autoClose: false, start: 0, end: limit })) {
      size += (chunk as Buffer).length;
      if (size > limit) throw new FileLimitError(path, limit);
      chunks.push(chunk as Buffer);
    }
    return chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, size);
  });
}

function importLimit(source: string, cause: unknown): Error {
  return new Error(`${source} exceeds Node.js’s maximum string size. Reduce or split the input and rerun the analysis.`, { cause });
}

export async function readTextImport(path: string): Promise<Buffer> {
  try {
    // UTF-8 needs at most three bytes per UTF-16 code unit. The string itself is limited during decoding.
    return await readBoundedFile(path, bufferLimits.MAX_STRING_LENGTH * 3);
  } catch (error) {
    if (error instanceof FileLimitError) throw importLimit(path, error);
    throw error;
  }
}

export function importString(source: string, decode: () => string): string {
  try {
    return decode();
  } catch (error) {
    if (error instanceof Error && ('code' in error && error.code === 'ERR_STRING_TOO_LONG'
      || error instanceof RangeError && error.message === 'Invalid string length')) throw importLimit(source, error);
    throw error;
  }
}
