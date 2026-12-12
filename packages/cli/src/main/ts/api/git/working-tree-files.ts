import { lstat, readdir } from 'node:fs/promises';
import { isAbsolute, join, posix, relative, sep } from 'node:path';
import { isExcludedDirectory } from '@repometry/core/internal/model/snapshot.js';

export interface WorkingTreePaths {
  readonly excludes: (path: string) => boolean;
  readonly gitPaths?: readonly string[];
}

interface WorkingFileVisitor {
  candidate(path: string): boolean;
  listed(path: string): void;
  read(path: string, absolute: string, size?: number): Promise<void>;
}

export function containsPath(parent: string, path: string): boolean {
  const rest = relative(parent, path);
  return rest === '' || (!isAbsolute(rest) && rest !== '..' && !rest.startsWith(`..${sep}`));
}

export function regularDirectories(root: string, excludes: WorkingTreePaths['excludes']): (path: string) => Promise<boolean> {
  const directories = new Map<string, Promise<boolean>>([['.', Promise.resolve(true)]]);

  function regularDirectory(path: string): Promise<boolean> {
    let allowed = directories.get(path);
    if (allowed === undefined) {
      allowed = checkDirectory(path);
      directories.set(path, allowed);
    }
    return allowed;
  }

  async function checkDirectory(path: string): Promise<boolean> {
    return !isExcludedDirectory(posix.basename(path)) && !excludes(path) && await regularDirectory(posix.dirname(path))
      && (await statIfPresent(join(root, path)))?.isDirectory() === true;
  }

  return regularDirectory;
}

export async function visitWorkingFiles(root: string, output: string, { excludes, gitPaths }: WorkingTreePaths,
  regularDirectory: (path: string) => Promise<boolean>, { candidate, listed, read }: WorkingFileVisitor): Promise<void> {
  // Overlap bounded file reads without leaving reads in flight after an error.
  const readsPerBatch = 16;
  const pending: (() => Promise<void>)[] = [];

  async function flush(): Promise<void> {
    const results = await Promise.allSettled(pending.splice(0).map(load => load()));
    const failed = results.find(result => result.status === 'rejected');
    if (failed !== undefined) throw failed.reason;
  }

  async function visit(folder: string, prefix: string): Promise<void> {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = prefix + entry.name;
      const absolute = join(folder, entry.name);
      listed(path);
      if (excludes(path)) continue;
      if (entry.isDirectory() && !isExcludedDirectory(entry.name) && absolute !== output) {
        await visit(absolute, `${path}/`);
      } else if (entry.isFile()) {
        pending.push(() => read(path, absolute));
        if (pending.length === readsPerBatch) await flush();
      }
    }
  }

  async function visitIndexed(paths: readonly string[]): Promise<void> {
    for (const path of paths) {
      const absolute = join(root, path);
      listed(path);
      if (excludes(path) || !containsPath(root, absolute) || containsPath(output, absolute)) continue;
      if (!candidate(path)) continue;
      pending.push(async () => {
        if (!await regularDirectory(posix.dirname(path))) return;
        const stat = await statIfPresent(absolute);
        if (stat?.isFile()) await read(path, absolute, stat.size);
      });
      if (pending.length === readsPerBatch) await flush();
    }
  }

  if (gitPaths === undefined) await visit(root, '');
  else await visitIndexed(gitPaths);
  await flush();
}

export async function statIfPresent(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return undefined;
    throw error;
  }
}
