import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { projectionCacheDirectory } from '@repometry/core/internal/model/cache-root.js';
import { withIdleRepositoryCache } from './repositories.js';

export { cacheRoot } from '@repometry/core/internal/model/cache-root.js';

export async function clearCaches(root: string): Promise<readonly string[]> {
  // Also clean the parser cache used by older Repometry versions.
  const directories = ['sources', 'go-parsers-v1', 'repos', 'registry', projectionCacheDirectory];
  return withIdleRepositoryCache(root, async () => {
    await Promise.all(directories.map(directory => rm(join(root, directory), { recursive: true, force: true })));
    return directories;
  });
}
