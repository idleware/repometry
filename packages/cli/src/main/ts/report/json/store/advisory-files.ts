import { lstat, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { advisoryId, readAdvisoryRecord } from '@repometry/core/internal/model/dependency-advisory.js';
import type { AdvisoryRecord } from '@repometry/core/internal/model/dependency-advisory.js';
import { checkDirectory, ensureDirectory, hasCode } from './directory.js';
import { replaceFile } from './replace-file.js';

export function advisoryPath(id: string): string {
  if (!advisoryId(id)) throw new Error('Invalid advisory ID');
  return `advisories/${id}.json`;
}

export async function readLocalAdvisory(directory: string, id: string): Promise<AdvisoryRecord | undefined> {
  const path = join(directory, advisoryPath(id));
  try {
    await checkDirectory(join(directory, 'advisories'));
    if (!(await lstat(path)).isFile()) throw new Error('Expected a regular advisory file');
    return readAdvisoryRecord(id, await readFile(path, 'utf8'));
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return undefined;
    throw error;
  }
}

export async function writeLocalAdvisory(directory: string, record: AdvisoryRecord): Promise<void> {
  const path = advisoryPath(record.id);
  const previous = await readLocalAdvisory(directory, record.id);
  if (previous !== undefined && Date.parse(previous.modified) >= Date.parse(record.modified)) return;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const folder = join(directory, 'advisories');
  await ensureDirectory(folder);
  await replaceFile(folder, path.slice(path.indexOf('/') + 1), JSON.stringify(record) + '\n');
}
