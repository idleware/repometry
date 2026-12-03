import { realpath } from 'node:fs/promises';
import { FileLimitError, readBoundedFile } from '../files/bounded.js';
import { basename } from 'node:path';
import { maxLicenseFileBytes } from '@repometry/core/internal/model/license-evidence.js';
import type { ImportedLicenseEvidence, LicenseImportFile, LicenseInput } from '@repometry/core/internal/model/license-evidence.js';
import { repositoryPath } from './repository-path.js';

export async function readLicenseImports(inputs: readonly LicenseInput[], root: string): Promise<ImportedLicenseEvidence> {
  const files: LicenseImportFile[] = [];
  const skipped: ImportedLicenseEvidence['skipped'][number][] = [];
  for (const [index, { format, file }] of inputs.entries()) {
    const path = repositoryPath(root, await realpath(file)) ?? 'imports/' + (index + 1) + '/' + basename(file).replace(/[\0\r\n]/g, '_');
    try {
      files.push({ path, bytes: await readBoundedFile(file, maxLicenseFileBytes), format });
    } catch (error) {
      if (!(error instanceof FileLimitError)) throw error;
      skipped.push({ path, message: 'SBOM exceeds the 64 MiB license input limit.' });
    }
  }
  const formats = [...new Set(inputs.map(({ format }) => format))].sort();
  return { formats, files, skipped };
}
