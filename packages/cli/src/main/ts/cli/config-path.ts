import { lstat, realpath } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { repositoryPath } from '../api/import/repository-path.js';

export async function configuredPath(root: string, path: string, key: 'imports' | 'reports'): Promise<string> {
  const contained = repositoryPath(root, path);
  if (contained === null) throw outsideRepository(key);
  const physicalRoot = await realpath(root);
  const target = resolve(physicalRoot, contained);
  const ancestor = await existingAncestor(target);
  const physical = await realpath(ancestor).catch(() => { throw outsideRepository(key); });
  if (physical !== physicalRoot && repositoryPath(physicalRoot, physical) === null) throw outsideRepository(key);
  return resolve(root, contained);
}

async function existingAncestor(path: string): Promise<string> {
  try {
    await lstat(path);
    return path;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      const parent = dirname(path);
      if (parent !== path) return existingAncestor(parent);
    }
    throw error;
  }
}

function outsideRepository(key: string): Error {
  return new Error('Config ' + key + ' paths must stay inside the repository');
}
