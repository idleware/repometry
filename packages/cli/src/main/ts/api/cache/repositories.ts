import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, sep } from 'node:path';

export async function withRepositoryLock<T>(cache: string, key: string, operation: () => Promise<T>,
  busy = 'This cached repository is already in use'): Promise<T> {
  const name = key.normalize('NFC').toLowerCase();
  const locks = join(cache, 'repo-locks');
  const lock = join(locks, createHash('sha256').update(name).digest('hex'));
  await withCacheGuard(cache, async () => {
    await mkdir(locks, { recursive: true });
    const inUse = await Promise.all((await readdir(locks)).map(entry => activeLock(join(locks, entry))));
    if (inUse.some(active => active !== undefined &&
      (active === name || active.startsWith(name + sep) || name.startsWith(active + sep)))) throw new Error(busy);
    await writeFile(lock, process.pid + '\n' + name, { flag: 'wx' });
  });
  try {
    return await operation();
  } finally {
    await rm(lock, { force: true });
  }
}

export function withIdleRepositoryCache<T>(cache: string, operation: () => Promise<T>): Promise<T> {
  return withRepositoryLock(cache, 'repos', operation, 'A cached repository is in use');
}

async function activeLock(path: string): Promise<string | undefined> {
  let contents: string;
  try {
    contents = await readFile(path, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
  const [owner, name] = contents.split('\n');
  const pid = Number(owner);
  if (!Number.isSafeInteger(pid) || pid <= 0 || !name) throw new Error('Invalid repository cache lock at ' + path);
  try {
    process.kill(pid, 0);
    return name;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EPERM') return name;
    if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) throw error;
    await rm(path, { force: true });
    return undefined;
  }
}

async function withCacheGuard<T>(cache: string, operation: () => Promise<T>): Promise<T> {
  await mkdir(cache, { recursive: true });
  const path = join(cache, 'repo-cache.lock');
  try {
    await mkdir(path);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
      throw new Error('The repository cache is busy', { cause: error });
    }
    throw error;
  }
  try {
    return await operation();
  } finally {
    await rm(path, { recursive: true, force: true });
  }
}
