import type { Invocation } from './arguments.js';
import { lstat, realpath } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { repositoryPath } from '../api/import/repository-path.js';

type ConfigPath = 'imports' | 'reports' | 'configuration';

export async function configuredPath(root: string, path: string, key: ConfigPath, remote = false): Promise<string> {
  const contained = repositoryPath(root, path);
  if (contained === null) throw outsideRepository(key);
  const physicalRoot = await realpath(root);
  const target = resolve(physicalRoot, contained);
  const ancestor = await existingAncestor(target);
  const physical = await realpath(ancestor).catch(() => { throw outsideRepository(key); });
  if (physical !== physicalRoot && repositoryPath(physicalRoot, physical) === null) throw outsideRepository(key);
  if (remote && key === 'reports' && relative(ancestor, physical) !== '') throw new Error('Remote report paths must not follow symlinks');
  if (remote && [contained, relative(physicalRoot, physical)].some(path => path.split(/[/\\]/)[0]?.toLowerCase() === '.git')) {
    throw new Error('Config ' + key + ' paths may not enter Git metadata');
  }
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

export function fileOption(input: Invocation, root: string, directory: string, file: string, kind: 'imports' | 'reports') {
  if (!input.remote) return resolve(directory, file);
  if (kind === 'imports' && resolve(root, file) === root) return root;
  return configuredPath(root, file, kind, true);
}
