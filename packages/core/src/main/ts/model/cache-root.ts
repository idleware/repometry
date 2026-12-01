import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/** The machine-wide Repometry cache: cloned repositories, source blobs and registry metadata. */
export function cacheRoot(env: NodeJS.ProcessEnv = process.env, system = process.platform, home = homedir()): string {
  if (env.REPOMETRY_CACHE_DIR) return resolve(env.REPOMETRY_CACHE_DIR);
  if (env.XDG_CACHE_HOME) return resolve(env.XDG_CACHE_HOME, 'repometry');
  if (system === 'darwin') return join(home, 'Library', 'Caches', 'repometry');
  if (system === 'win32' && env.LOCALAPPDATA) return resolve(env.LOCALAPPDATA, 'repometry', 'cache');
  return join(home, '.cache', 'repometry');
}
