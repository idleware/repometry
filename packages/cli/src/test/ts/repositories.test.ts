import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { withIdleRepositoryCache, withRepositoryLock } from '../../main/ts/api/cache/repositories.js';

async function cacheDirectory(t: TestContext): Promise<string> {
  const cache = await mkdtemp(join(tmpdir(), 'repometry-repo-locks-'));
  t.after(() => rm(cache, { recursive: true, force: true }));
  return cache;
}

const locks = (cache: string) => readdir(join(cache, 'repo-locks')).catch(() => [] as string[]);

/** Runs `inside` while a lock on `key` is held. */
async function holding<T>(cache: string, key: string, inside: () => Promise<T>): Promise<T> {
  return withRepositoryLock(cache, key, inside);
}

test('a repository lock is refused while another holds the same repository, however its name is cased or normalised', async t => {
  const cache = await cacheDirectory(t);
  await holding(cache, 'repos/Café', async () => {
    for (const key of ['repos/Café', 'REPOS/CAFÉ', 'repos/Café']) {
      await assert.rejects(withRepositoryLock(cache, key, async () => 'ran'), { message: 'This cached repository is already in use' }, key);
    }
  });
});

test('a repository lock conflicts with a folder above or below the held one, and with nothing else', async t => {
  const cache = await cacheDirectory(t);
  await holding(cache, `repos${sep}host${sep}owner`, async () => {
    for (const key of ['repos', `repos${sep}host`, `repos${sep}host${sep}owner${sep}project`]) {
      await assert.rejects(withRepositoryLock(cache, key, async () => 'ran'), /already in use/, key);
    }
    for (const key of [`repos${sep}host2`, `repos${sep}host${sep}owner2`, 'reposx']) {
      assert.equal(await withRepositoryLock(cache, key, async () => 'ran'), 'ran', key);
    }
  });
});

test('the idle-cache lock names the cache rather than a repository, and waits for no repository to be in use', async t => {
  const cache = await cacheDirectory(t);
  await holding(cache, `repos${sep}host${sep}owner`, async () => {
    await assert.rejects(withIdleRepositoryCache(cache, async () => 'ran'), { message: 'A cached repository is in use' });
  });
  assert.equal(await withIdleRepositoryCache(cache, async () => 'ran'), 'ran');
});

test('a lock is released when its operation finishes or fails, and the cache guard with it', async t => {
  const cache = await cacheDirectory(t);
  assert.equal(await withRepositoryLock(cache, 'repos/a', async () => 'done'), 'done');
  await assert.rejects(withRepositoryLock(cache, 'repos/a', async () => { throw new Error('operation failed'); }), { message: 'operation failed' });
  assert.deepEqual(await locks(cache), []);
  assert.equal(await withRepositoryLock(cache, 'repos/a', async () => 'again'), 'again');
  assert.deepEqual((await readdir(cache)).sort(), ['repo-locks']);
});

test('a lock left behind by a process that is gone is removed and does not block the repository', async t => {
  const cache = await cacheDirectory(t);
  const finished = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
  const stale = join(cache, 'repo-locks', 'stale');
  await mkdir(join(cache, 'repo-locks'), { recursive: true });
  await writeFile(stale, `${finished.stdout}\nrepos/a`);
  assert.equal(await withRepositoryLock(cache, 'repos/a', async () => (await locks(cache)).includes('stale')), false);
  assert.deepEqual(await locks(cache), []);
});

test('a lock of a live process this process may not signal still blocks the repository', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async t => {
  const cache = await cacheDirectory(t);
  await mkdir(join(cache, 'repo-locks'), { recursive: true });
  await writeFile(join(cache, 'repo-locks', 'init'), '1\nrepos/a');
  await assert.rejects(withRepositoryLock(cache, 'repos/a', async () => 'ran'), /already in use/);
  assert.deepEqual(await locks(cache), ['init']);
});

test('a lock entry that vanishes before it is read is ignored', { skip: process.platform === 'win32' }, async t => {
  const cache = await cacheDirectory(t);
  await mkdir(join(cache, 'repo-locks'), { recursive: true });
  await symlink(join(cache, 'nowhere'), join(cache, 'repo-locks', 'dangling'));
  assert.equal(await withRepositoryLock(cache, 'repos/a', async () => 'ran'), 'ran');
});

test('a lock file that names no process or no repository is reported rather than ignored', async t => {
  const cache = await cacheDirectory(t);
  await mkdir(join(cache, 'repo-locks'), { recursive: true });
  const broken = join(cache, 'repo-locks', 'broken');
  for (const contents of ['', 'abc\nrepos/a', '0\nrepos/a', '-4\nrepos/a', `${process.pid}\n`]) {
    await writeFile(broken, contents);
    await assert.rejects(withRepositoryLock(cache, 'repos/a', async () => 'ran'), { message: `Invalid repository cache lock at ${broken}` }, JSON.stringify(contents));
  }
});

test('a second lock request while the cache guard is held fails as busy and leaves the guard to its owner', async t => {
  const cache = await cacheDirectory(t);
  await mkdir(join(cache, 'repo-cache.lock'), { recursive: true });
  await assert.rejects(withRepositoryLock(cache, 'repos/a', async () => 'ran'),
    (error: Error) => error.message === 'The repository cache is busy' && (error.cause as { code?: string })?.code === 'EEXIST');
  assert.deepEqual(await readdir(cache), ['repo-cache.lock']);
});

test('a lock entry that cannot be read as a file is an error rather than a free repository', async t => {
  const cache = await cacheDirectory(t);
  await mkdir(join(cache, 'repo-locks', 'folder'), { recursive: true });
  await assert.rejects(withRepositoryLock(cache, 'repos/a', async () => 'ran'), { code: 'EISDIR' });
});

test('a cache folder that cannot be written fails with the system error and leaves nothing behind', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async t => {
  const cache = await cacheDirectory(t);
  await chmod(cache, 0o500);
  await assert.rejects(withRepositoryLock(cache, 'repos/a', async () => 'ran'), { code: 'EACCES' });
  await chmod(cache, 0o700);
  assert.deepEqual(await readdir(cache), []);
});
