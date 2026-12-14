import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { advisoryDate } from '@repometry/core/internal/dependencies.js';
import { digest, isRecord } from '@repometry/core/internal/inputs.js';

export interface Meta {
  readonly digest: string;
  readonly fetchedAt: string;
  readonly etag?: string;
  readonly lastModified?: string;
}

export interface Copy {
  readonly meta: Meta;
  readonly bytes: Buffer;
}

function isMeta(value: unknown): value is Meta {
  if (!isRecord(value) || typeof value.digest !== 'string' || !advisoryDate(value.fetchedAt)) return false;
  return optionalText(value.etag) && optionalText(value.lastModified);
}

function optionalText(value: unknown): boolean {
  return value === undefined || typeof value === 'string';
}

/** The cached copy, or undefined when it is missing or its bytes are not the ones its metadata names. */
export async function readCopy(directory: string): Promise<Copy | undefined> {
  try {
    const meta: unknown = JSON.parse(await readFile(join(directory, 'all.json'), 'utf8'));
    if (!isMeta(meta)) return undefined;
    const bytes = await readFile(join(directory, 'all.zip'));
    return digest(bytes) === meta.digest ? { meta, bytes } : undefined;
  } catch {
    return undefined;
  }
}

export async function writeCopy(directory: string, { meta, bytes }: Copy, changed: boolean): Promise<void> {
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
