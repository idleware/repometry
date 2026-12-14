import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { GitBlobReader, readBlobs } from '../../main/ts/api/git/git-blob-reader.js';

async function temporary(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'repometry-blob-reader-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function repository(t: TestContext) {
  const root = await temporary(t);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: root, encoding: 'utf8' }).trim();
  git('init', '--quiet', '-b', 'main');
  await writeFile(join(root, 'a.txt'), 'alpha\n');
  git('add', '-A');
  git('commit', '--quiet', '-m', 'files');
  return { root, tree: git('rev-parse', 'HEAD^{tree}'), blob: git('rev-parse', 'HEAD:a.txt') };
}

/** Puts a `git` that answers every cat-file request with the given raw output ahead of the real one, until the test ends. */
async function fakeGit(t: TestContext, output: string): Promise<void> {
  const directory = await temporary(t);
  await writeFile(join(directory, 'git'), [
    '#!/usr/bin/env node',
    `process.stdin.once('data', () => process.stdout.write(${JSON.stringify(output)}));`,
  ].join('\n'), { mode: 0o755 });
  const original = process.env.PATH;
  process.env.PATH = [directory, dirname(process.execPath), original].filter(Boolean).join(delimiter);
  t.after(() => { process.env.PATH = original; });
}

test('a blob reader answers names in order, reads a missing name as undefined and resolves a tree to its ID', async t => {
  const { root, tree, blob } = await repository(t);
  const reader = new GitBlobReader(root);
  t.after(() => reader.close());
  assert.deepEqual((await reader.read(['HEAD:a.txt', 'HEAD:missing.txt', `${blob}`])).map(bytes => bytes?.toString()), ['alpha\n', undefined, 'alpha\n']);
  assert.equal(await reader.id('HEAD^{tree}'), tree);
  assert.equal(await reader.id('HEAD:missing.txt'), undefined);
});

test('a blob reader refuses a name with a line break, which would split the request', async t => {
  const { root } = await repository(t);
  const reader = new GitBlobReader(root);
  await assert.rejects(reader.read(['HEAD:a.txt\nHEAD:b.txt']), /Invalid Git object name/);
  await assert.rejects(reader.id('HEAD\r'), /Invalid Git object name/);
});

test('a blob read of a name that resolves to a tree rejects instead of returning tree bytes', async t => {
  const { root } = await repository(t);
  const reader = new GitBlobReader(root);
  t.after(() => reader.close());
  await assert.rejects(reader.read(['HEAD^{tree}']), /Unexpected Git object: HEAD\^\{tree\}/);
});

test('a blob reader rejects a reply that is not a Git object header, or a body that is not terminated', { skip: process.platform === 'win32' }, async t => {
  await fakeGit(t, 'garbage\n');
  await assert.rejects(new GitBlobReader(tmpdir()).read(['HEAD:a.txt']), /Unexpected Git object: HEAD:a\.txt/);
  await fakeGit(t, `${'a'.repeat(40)} blob 3\nabcX`);
  await assert.rejects(new GitBlobReader(tmpdir()).read(['HEAD:a.txt']), /Invalid Git object terminator: HEAD:a\.txt/);
});

test('reading blobs by ID in a directory that is not a repository fails with the text Git printed', async t => {
  await assert.rejects(readBlobs(await temporary(t), ['a'.repeat(40)]), /^Error: git cat-file failed: fatal: not a git repository/);
});

test('reading blobs without a Git executable fails with the system error, not as a Git failure', { skip: process.platform === 'win32' }, async t => {
  const empty = await temporary(t);
  const original = process.env.PATH;
  process.env.PATH = empty;
  t.after(() => { process.env.PATH = original; });
  await assert.rejects(readBlobs(empty, ['a'.repeat(40)]), { code: 'ENOENT', syscall: /^spawn/ });
});
