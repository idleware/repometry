import { open, realpath } from 'node:fs/promises';
import { basename } from 'node:path';
import { maxLicenseFileBytes } from '@repometry/core/internal/model/license-evidence.js';
import type { ImportedLicenseEvidence, LicenseImportFile, LicenseInput } from '@repometry/core/internal/model/license-evidence.js';
import { repositoryPath } from './repository-path.js';

export async function readLicenseImports(inputs: readonly LicenseInput[], root: string): Promise<ImportedLicenseEvidence> {
  const files: LicenseImportFile[] = [];
  const skipped: ImportedLicenseEvidence['skipped'][number][] = [];
  for (const [index, { format, file }] of inputs.entries()) {
    const path = repositoryPath(root, await realpath(file)) ?? 'imports/' + (index + 1) + '/' + basename(file).replace(/[\0\r\n]/g, '_');
    const handle = await open(file, 'r');
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) throw new Error('Expected an SBOM file: ' + path);
      const parts: Buffer[] = [];
      if (stat.size <= maxLicenseFileBytes) {
        for await (const part of handle.createReadStream({ autoClose: false, start: 0, end: maxLicenseFileBytes })) {
          parts.push(part as Buffer);
        }
      }
      const length = parts.reduce((size, part) => size + part.byteLength, 0);
      if (stat.size > maxLicenseFileBytes || length > maxLicenseFileBytes) {
        skipped.push({ path, message: 'SBOM exceeds the 64 MiB license input limit.' });
      } else {
        files.push({ path, bytes: Buffer.concat(parts, length), format });
      }
    } finally {
      await handle.close();
    }
  }
  const formats = [...new Set(inputs.map(({ format }) => format))].sort();
  return { formats, files, skipped };
}
