import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { GitBlobBatch } from '../../main/ts/api/git/blob-batch.js';
import { readLocalSources } from '../../main/ts/api/git/local-sources.js';

const identity = { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' };

function git(root: string, args: readonly string[]): string {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', env: { ...process.env, ...identity } });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

async function commit(root: string, files: Readonly<Record<string, string | Uint8Array>>): Promise<string> {
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), content);
  }
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'files']);
  return git(root, ['rev-parse', 'HEAD']);
}

async function temporary(t: TestContext, prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function fixture(t: TestContext) {
  const root = await temporary(t, 'repometry-local-sources-repo-');
  git(root, ['init', '-q', '-b', 'main']);
  const first = await commit(root, {
    'a.txt': 'alpha\nüñí\n',
    'other.txt': 'other\n',
    'dir/b.txt': 'nested\n',
    'nul.bin': Buffer.from([0x61, 0, 0x62]),
    'latin1.txt': Buffer.from([0x61, 0xff, 0xfe, 0x62]),
  });
  const second = await commit(root, { 'later.txt': 'later\n' });
  const sources = readLocalSources(root, await temporary(t, 'repometry-local-sources-cache-'));
  t.after(() => sources.close());
  return { root, first, second, sources };
}

const children = () => process.getActiveResourcesInfo().filter(name => name === 'ProcessWrap').length;

async function settled(count: number): Promise<void> {
  for (let attempt = 0; attempt < 100 && children() !== count; attempt += 1) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(children(), count);
}

test('a source read returns the exact bytes of a file at a commit, again from the cache, and other files through the same reader', async t => {
  const { first, sources } = await fixture(t);
  const expected = Buffer.from('alpha\nüñí\n');
  assert.deepEqual(await sources.read(first, 'a.txt'), expected);
  assert.deepEqual(await sources.read(first, 'a.txt'), expected);
  assert.deepEqual(await sources.read(first, 'dir/b.txt'), Buffer.from('nested\n'));
  assert.deepEqual(await sources.read(first, 'other.txt'), Buffer.from('other\n'));
});

test('source reads started at once all resolve with their own content', async t => {
  const { first, second, sources } = await fixture(t);
  const reads = await Promise.all([
    sources.read(first, 'a.txt'), sources.read(first, 'other.txt'), sources.read(second, 'later.txt'),
    sources.read(first, 'dir/b.txt'), sources.read(first, 'a.txt'),
  ]);
  assert.deepEqual(reads.map(bytes => bytes?.toString()), ['alpha\nüñí\n', 'other\n', 'later\n', 'nested\n', 'alpha\nüñí\n']);
});

test('a source read of a missing path, or of a path that exists only in a later commit, is undefined', async t => {
  const { first, second, sources } = await fixture(t);
  assert.equal(await sources.read(first, 'missing.txt'), undefined);
  assert.equal(await sources.read(first, 'later.txt'), undefined);
  assert.deepEqual(await sources.read(second, 'later.txt'), Buffer.from('later\n'));
});

test('a source read of an invalid revision is undefined and starts no git process', async t => {
  const { first, sources } = await fixture(t);
  const before = children();
  for (const revision of ['main', first.slice(0, 7), first.toUpperCase(), `${first}\n`, '-' + first.slice(1), '']) {
    assert.equal(await sources.read(revision, 'a.txt'), undefined, JSON.stringify(revision));
  }
  assert.equal(children(), before);
});

test('a source read of an invalid path is undefined', async t => {
  const { first, sources } = await fixture(t);
  for (const path of ['/a.txt', '../a.txt', 'dir/../a.txt', './a.txt', 'dir//b.txt', 'dir\\b.txt', 'a.txt\n', 'C:a.txt', '']) {
    assert.equal(await sources.read(first, path), undefined, JSON.stringify(path));
  }
});

test('a source read of a file with a NUL byte is undefined', async t => {
  const { first, sources } = await fixture(t);
  assert.equal(await sources.read(first, 'nul.bin'), undefined);
});

test('a source read of a file that is not valid UTF-8 is undefined', async t => {
  const { first, sources } = await fixture(t);
  assert.equal(await sources.read(first, 'latin1.txt'), undefined);
});

test('a source read of a directory path is undefined', async t => {
  const { first, sources } = await fixture(t);
  assert.equal(await sources.read(first, 'dir'), undefined);
});

test('a source read with an aborted signal rejects before reading', async t => {
  const { first, sources } = await fixture(t);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(sources.read(first, 'a.txt', controller.signal), { name: 'AbortError' });
});

test('a source read aborted while running rejects and a later read still works', async t => {
  const { root, sources } = await fixture(t);
  const big = await commit(root, { 'big.txt': 'x'.repeat(31) + '\n'.repeat(1) + 'y'.repeat(8 * 1024 * 1024) });
  const controller = new AbortController();
  const pending = sources.read(big, 'big.txt', controller.signal);
  setImmediate(() => controller.abort());
  await assert.rejects(pending);
  assert.equal((await sources.read(big, 'big.txt'))?.length, 32 + 8 * 1024 * 1024);
  assert.deepEqual(await sources.read(big, 'other.txt'), Buffer.from('other\n'));
});

test('closing the sources ends the git process, a later read starts a new one and nothing stays alive after the last close', async t => {
  const { first, sources } = await fixture(t);
  const idle = children();
  await sources.read(first, 'a.txt');
  await sources.read(first, 'other.txt');
  assert.equal(children(), idle + 1);
  sources.close();
  await settled(idle);
  assert.deepEqual(await sources.read(first, 'dir/b.txt'), Buffer.from('nested\n'));
  assert.equal(children(), idle + 1);
  sources.close();
  await settled(idle);
});

test('a blob batch read throws on an invalid object ID and returns undefined for an unknown well-formed ID', async t => {
  const root = await temporary(t, 'repometry-blob-batch-');
  git(root, ['init', '-q', '-b', 'main']);
  const first = await commit(root, { 'a.txt': 'alpha\n' });
  const batch = new GitBlobBatch(root);
  t.after(() => batch.close());
  assert.throws(() => batch.read('HEAD'), /Invalid source blob ID/);
  assert.throws(() => batch.read('abc'), /Invalid source blob ID/);
  assert.throws(() => batch.read(`${first}\nHEAD`), /Invalid source blob ID/);
  assert.equal(await batch.read('0'.repeat(40)), undefined);
  const oid = git(root, ['rev-parse', `${first}:a.txt`]);
  assert.deepEqual(await batch.read(oid), Buffer.from('alpha\n'));
});
