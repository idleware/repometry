import { mkdir, mkdtemp, realpath, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { hasCode } from '../../json/store/directory.js';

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

/** Paths created or registered before the destination is changed. */
export function stagedAssets(staging: string) {
  const directories = new Set<string>();
  const staged = new Set<string>();
  async function write(name: string, bytes: Buffer) {
    if (staged.has(name)) return;
    const slash = name.indexOf('/');
    if (slash >= 0) {
      const directory = name.slice(0, slash);
      if (!directories.has(directory)) {
        await mkdir(join(staging, directory), { recursive: true });
        directories.add(directory);
      }
    }
    await writeFile(join(staging, name), bytes, { mode: 0o644 });
    staged.add(name);
  }
  function registerPrepared(names: Iterable<string>) {
    for (const name of names) {
      staged.add(name);
      directories.add(name.slice(0, name.indexOf('/')));
    }
  }
  return { staging, directories, staged, write, registerPrepared };
}
