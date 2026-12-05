import { mkdtemp, realpath, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { hasCode } from '@repometry/report/internal/json/store/directory.js';

/** Keep a killed writer's private spool outside the published report, on the device used by rename. */
export async function exportStaging(destination: string, device: number): Promise<string> {
  const output = await realpath(destination);
  for (const root of new Set([tmpdir(), dirname(output)])) {
    try {
      const parent = await realpath(root);
      const rel = relative(output, parent);
      const outside = rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel);
      if (outside && (await stat(parent)).dev === device) return await mkdtemp(join(parent, '.repometry-export-'));
    } catch (error) {
      if (!['ENOENT', 'EPERM', 'EACCES', 'EROFS'].some(code => hasCode(error, code))) throw error;
    }
  }
  // An isolated mount or writable directory with inaccessible parents still supports in-place file installation.
  return mkdtemp(join(output, '.export-'));
}
