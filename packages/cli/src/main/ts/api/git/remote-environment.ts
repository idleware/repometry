import { AsyncLocalStorage } from 'node:async_hooks';

const remote = new AsyncLocalStorage<boolean>();
const checkoutVariables = [
  'GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_GRAFT_FILE', 'GIT_SHALLOW_FILE', 'GIT_QUARANTINE_PATH',
];

export function withRemoteGit<T>(enabled: boolean, operation: () => T): T {
  return enabled ? remote.run(true, operation) : operation();
}

export function remoteGitEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_ALLOW_PROTOCOL: 'https:ssh', GIT_LFS_SKIP_SMUDGE: '1',
    GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '0' };
  for (const name of checkoutVariables) delete env[name];
  return env;
}

/** Cached clones can retrieve historical blobs from their promisor remote. */
export function remoteGitReadEnvironment(): NodeJS.ProcessEnv | undefined {
  return remote.getStore() ? remoteGitEnvironment() : undefined;
}
