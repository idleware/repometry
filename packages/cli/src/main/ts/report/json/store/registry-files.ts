import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { registryRecordPath } from '@repometry/core/internal/model/dependency-registry.js';
import type { RegistryRecord } from '@repometry/core/internal/model/dependency-registry.js';
import { replaceFile } from './replace-file.js';

/** A published package version's metadata does not change, so the first saved record of a version stays. */
export async function writeLocalRegistryRecord(directory: string, record: RegistryRecord): Promise<void> {
  const path = registryRecordPath(record.ecosystem, record.name, record.version);
  if (path === undefined) return;
  const folder = join(directory, 'registry', dirname(path));
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await replaceFile(folder, path.slice(path.lastIndexOf('/') + 1), JSON.stringify(record) + '\n', true);
}
