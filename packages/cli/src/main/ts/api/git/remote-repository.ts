import { spawn } from 'node:child_process';
import { lstat, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { withRepositoryLock } from '../cache/repositories.js';
import { gitExecutable } from './git-executable.js';
import { remoteGitEnvironment, withRemoteGit } from './remote-environment.js';

export interface RemoteRepository {
  readonly url: string;
  readonly cacheKey: readonly string[];
}

const scheme = /^[a-z][a-z\d+.-]*:\/\//i;
const scp = /^([a-z0-9._-]+)@([a-z0-9.-]+|\[[a-f0-9:]+\]):([^\s]+)$/i;
const pathPart = /^[\p{L}\p{M}\p{N}_.~-]+$/u;
const gitIdleMs = 120_000;
const maxGitOutputBytes = 64 * 1024 * 1024;
const reserved = /^(?:\.git|con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

export function isRepositoryUrl(value: string): boolean {
  return scheme.test(value) || /^(?:https?|ssh|file|git|ftp):/i.test(value) || /^[^/\\:]+::/.test(value) || /^[^/\\:@]+@[^/\\:]+:/.test(value);
}

/** Return undefined for a filesystem target and reject unsupported Git transports. */
export function parseRepositoryUrl(value: string): RemoteRepository | undefined {
  if (value.startsWith('-')) throw invalidUrl();
  if (!isRepositoryUrl(value)) return undefined;
  if (/[\s\x00-\x1f\x7f\\]/.test(value)) throw invalidUrl();
  const shorthand = scp.exec(value);
  let host: string;
  let path: string;
  try {
    if (shorthand) {
      if (shorthand[1]!.startsWith('-')) throw invalidUrl();
      host = new URL('ssh://' + shorthand[2]).hostname.toLowerCase();
      path = shorthand[3]!.replace(/^\//, '');
    } else {
      const match = /^(https|ssh):\/\/[^/]+\/(.+)$/i.exec(value);
      if (!match) throw invalidUrl();
      const url = new URL(value);
      if (!url.hostname || url.password || url.protocol === 'https:' && url.username || url.search || url.hash) throw invalidUrl();
      if (url.username && !/^[a-z0-9._][a-z0-9._-]*$/i.test(decodeURIComponent(url.username))) throw invalidUrl();
      host = url.hostname.toLowerCase() + (url.port ? '-' + url.port : '');
      path = match[2]!;
    }
    const parts = path.split('/').map(decodeURIComponent);
    const last = parts.length - 1;
    parts[last] = parts[last]!.replace(/\.git$/, '');
    host = host.replace(/[:\[\]]/g, '_');
    if (host.startsWith('-') || !/^[a-z\d._-]+$/i.test(host) || !validPart(host) || parts[0]?.startsWith('-') || !parts.every(validPart)) throw invalidUrl();
    return { url: value, cacheKey: [host, ...parts] };
  } catch {
    throw invalidUrl();
  }
}

function validPart(part: string): boolean {
  return pathPart.test(part) && !part.endsWith('.') && !reserved.test(part);
}

function invalidUrl(): Error {
  return new Error('Use a folder or an HTTPS or SSH Git URL. Use Git credentials for authentication.');
}

class GitIdleError extends Error {}

export type RemoteGit = (cwd: string, args: readonly string[], input?: string) => Promise<string>;

// Git writes its own progress and errors to the terminal, so a long clone or fetch shows that it is alive.
export function runGit(cwd: string, args: readonly string[], input?: string, idleMs = gitIdleMs): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(gitExecutable(), ['--no-replace-objects', '-c', 'core.hooksPath=/dev/null',
      '-c', 'core.fsmonitor=false', '-c', 'maintenance.auto=false', ...args],
    { cwd, env: remoteGitEnvironment(), stdio: ['pipe', 'pipe', 'pipe'] });
    const output: Buffer[] = [];
    let bytes = 0;
    let failure: Error | undefined;
    const stop = (error: Error) => {
      failure ??= error;
      child.stdout.destroy();
      child.stderr.destroy();
      child.kill('SIGKILL');
    };
    const timer = setTimeout(() => stop(new GitIdleError(`Git made no progress for ${idleMs / 1000} s. Check the connection and retry.`)), idleMs);
    child.stdout.on('data', (chunk: Buffer) => {
      timer.refresh();
      bytes += chunk.length;
      if (bytes > maxGitOutputBytes) stop(new Error('Git produced more than 64 MiB of command output. Narrow the revision range.'));
      else output.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      timer.refresh();
      process.stderr.write(chunk);
    });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      if (failure) reject(failure);
      else if (code === 0) resolve(Buffer.concat(output, bytes).toString('utf8'));
      else reject(Object.assign(new Error(`git ${args.join(' ')} exited with ${code}`), { cmd: 'git', code }));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

/** Fetch the objects these commits read in one request; a blobless clone would otherwise fetch each one separately. */
export async function prefetchCommits(directory: string, commits: readonly string[], git: RemoteGit = runGit): Promise<void> {
  if (!commits.length) return;
  // Only a partial clone has a promisor remote to fetch the missing objects from. Git names it in either of two settings.
  const named = (await git(directory, ['config', '--get', 'extensions.partialClone']).catch(() => '')).trim();
  const flagged = (await git(directory, ['config', '--get-regexp', '^remote\\..+\\.promisor$']).catch(() => ''))
    .split('\n').map(line => /^remote\.(.+)\.promisor true$/.exec(line.trim())?.[1]).find(Boolean);
  const promisor = named || flagged;
  if (!promisor || promisor.startsWith('-')) return;
  const listing = await git(directory, ['rev-list', '--objects', '--missing=print', '--no-walk', '--stdin'], commits.join('\n') + '\n');
  const missing = listing.split('\n').filter(line => line.startsWith('?')).map(line => line.slice(1));
  if (!missing.length) return;
  process.stderr.write(`Fetching ${missing.length} objects for ${commits.length} commits.\n`);
  // Git prints why a fetch failed; the analysis still fetches what it reads one object at a time.
  await git(directory, ['-c', 'fetch.negotiationAlgorithm=noop', 'fetch', '--progress', promisor, '--no-tags', '--no-write-fetch-head',
    '--recurse-submodules=no', '--filter=blob:none', '--stdin'], missing.join('\n') + '\n').catch((error: unknown) => {
    if (error instanceof GitIdleError) throw error;
  });
}

/**
 * Runs an operation in the cached clone of a remote repository, cloning it first. `refresh: false` reuses an existing clone
 * without the network, for commands that only read what is saved in it.
 */
export function withCachedRepository<T>(cache: string, remote: RemoteRepository, operation: (directory: string) => Promise<T>,
  git = runGit, { refresh = true }: { readonly refresh?: boolean } = {}): Promise<T> {
  const repos = join(cache, 'repos');
  const directory = join(repos, ...remote.cacheKey);
  return withRepositoryLock(cache, relative(cache, directory), async () => {
    try {
      await checkCacheParents(repos, remote.cacheKey);
      if (await exists(directory)) {
        if (!await exists(join(directory, '.git'))) throw new Error('The cache path is a parent of another repository.');
        if (refresh) {
          process.stderr.write(`Updating ${remote.url}\n`);
          await update(directory, remote.url, git);
        }
      } else {
        process.stderr.write(`Cloning ${remote.url} into ${directory}\n`);
        await clone(directory, remote.url, git);
      }
    } catch (error) {
      if (error instanceof Error && 'cmd' in error) {
        throw new Error('Git could not prepare ' + remote.cacheKey.join('/') + '. Check access and the remote default branch.', { cause: error });
      }
      throw error;
    }
    await exists(join(directory, '.repometry'));
    return withRemoteGit(true, () => operation(directory));
  });
}

async function checkCacheParents(repos: string, key: readonly string[]): Promise<void> {
  let path = repos;
  for (const part of key) {
    if (!await exists(path)) return;
    if (await exists(join(path, '.git'))) throw new Error('The cache path would be inside another repository.');
    path = join(path, part);
  }
}

async function clone(directory: string, url: string, git: RemoteGit): Promise<void> {
  const parent = dirname(directory);
  await mkdir(parent, { recursive: true });
  const temporary = await mkdtemp(join(parent, '.clone-'));
  const checkout = join(temporary, 'repo');
  try {
    await git(temporary, ['clone', '--progress', '--filter=blob:none', '--no-recurse-submodules', '--template=', '--no-checkout', '--', url, checkout]);
    await checkoutDefault(checkout, git);
    await rename(checkout, directory);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

async function update(directory: string, url: string, git: RemoteGit): Promise<void> {
  // HTTPS and SSH URLs of one host and path share the clone; fetch from the URL given this time.
  const origin = (await git(directory, ['config', '--local', '--get', 'remote.origin.url'])).trim();
  if (origin !== url) await git(directory, ['remote', 'set-url', 'origin', url]);
  // Git 2.48 and later move the remote default branch during the fetch; older Git needs a second request for it.
  if (await followsRemoteHead(directory, git)) {
    await git(directory, ['-c', 'remote.origin.followRemoteHEAD=always', 'fetch', '--progress', '--prune', '--no-recurse-submodules', 'origin']);
  } else {
    await git(directory, ['fetch', '--progress', '--prune', '--no-recurse-submodules', 'origin']);
    await git(directory, ['remote', 'set-head', 'origin', '--auto']);
  }
  await checkoutDefault(directory, git);
}

async function followsRemoteHead(directory: string, git: RemoteGit): Promise<boolean> {
  const version = /(\d+)\.(\d+)/.exec(await git(directory, ['version']).catch(() => ''));
  const [major, minor] = version ? [Number(version[1]), Number(version[2])] : [0, 0];
  return major > 2 || (major === 2 && minor >= 48);
}

async function checkoutDefault(directory: string, git: RemoteGit): Promise<void> {
  const head = 'refs/remotes/origin/HEAD';
  const prefix = 'refs/remotes/origin/';
  const defaultRef = (await git(directory, ['symbolic-ref', head])).trim();
  const branch = defaultRef.startsWith(prefix) ? defaultRef.slice(prefix.length) : '';
  if (!branch || branch.startsWith('-')) throw new Error('Git did not identify a remote default branch');
  const entries = (await git(directory, ['ls-tree', '--name-only', '-z', head])).split('\0');
  if (entries.some(path => path.toLowerCase() === '.repometry')) {
    throw new Error('The remote default branch contains a tracked .repometry path reserved for the report store.');
  }
  await git(directory, [...await disabledFilters(directory, git), '-c', 'submodule.recurse=false',
    'checkout', '--progress', '--force', '--no-recurse-submodules', '-B', branch, head, '--']);
}

async function disabledFilters(directory: string, git: RemoteGit): Promise<string[]> {
  const names = await git(directory, ['config', '--null', '--name-only', '--get-regexp', '^filter[.].*[.](process|smudge|clean|required)$']).catch(error => {
    if (error instanceof Error && 'code' in error && error.code === 1) return '';
    throw error;
  });
  const filters = new Set(names.split('\0').filter(Boolean).map(name => name.slice(0, name.lastIndexOf('.'))));
  return [...filters].flatMap(name => ['-c', name + '.process=', '-c', name + '.smudge=', '-c', name + '.clean=', '-c', name + '.required=false']);
}

async function exists(path: string): Promise<boolean> {
  try {
    const stat = await lstat(path);
    if (!stat.isDirectory()) throw new Error('The repository cache path must be a directory');
    return true;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false;
    throw error;
  }
}
