import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { commitMetadataReader } from '../../main/ts/api/git/commit-metadata.js';
import { readGitLog } from '../../main/ts/api/git/git-log.js';

const identity = { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' };

function git(root: string, args: readonly string[]): string {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', env: { ...process.env, ...identity } });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

async function directory(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'repometry-commit-metadata-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

/** A main line of three commits with a side branch, by another author, merged into the third. */
async function history(t: TestContext): Promise<{ root: string; shas: string[] }> {
  const root = await directory(t);
  git(root, ['init', '-q', '-b', 'main']);
  const shas = [];
  git(root, ['commit', '-q', '--allow-empty', '-m', 'one']);
  shas.push(git(root, ['rev-parse', 'HEAD']));
  git(root, ['checkout', '-q', '-b', 'side']);
  git(root, ['commit', '-q', '--allow-empty', '-m', 'side', '--author', 'Other <other@example.com>']);
  git(root, ['checkout', '-q', 'main']);
  git(root, ['commit', '-q', '--allow-empty', '-m', 'two']);
  shas.push(git(root, ['rev-parse', 'HEAD']));
  git(root, ['merge', '-q', '--no-ff', '-m', 'three', 'side']);
  shas.push(git(root, ['rev-parse', 'HEAD']));
  return { root, shas };
}

test('commit metadata counts the commits each inspected commit reaches, merged branches included', async t => {
  const { root, shas } = await history(t);
  const metadata = await commitMetadataReader(root)(shas);
  assert.deepEqual(shas.map(sha => metadata.get(sha)?.commitCount), [1, 2, 4]);
});

test('commit metadata counts the authors each inspected commit reaches, merged branches included', async t => {
  const { root, shas } = await history(t);
  const metadata = await commitMetadataReader(root)(shas);
  assert.deepEqual(shas.map(sha => metadata.get(sha)?.contributorCount), [1, 1, 2]);
});

test('commit metadata gives no commit count in a shallow clone, where Git would undercount', async t => {
  const { root, shas } = await history(t);
  const shallow = join(await directory(t), 'clone');
  git(root, ['clone', '-q', '--depth', '1', pathToFileURL(root).href, shallow]);
  const metadata = await commitMetadataReader(shallow)([shas[2]!]);
  assert.equal(metadata.get(shas[2]!)?.subject, 'three');
  assert.equal(metadata.get(shas[2]!)?.commitCount, undefined);
  assert.equal(metadata.get(shas[2]!)?.contributorCount, undefined);
});

test('a reader remembers the metadata of the commits it has read, so asking again needs no Git', async t => {
  const { root, shas } = await history(t);
  const read = commitMetadataReader(root);
  const first = await read(shas);
  // Without its Git directory the repository can answer nothing: only the reader's memory can.
  await rename(join(root, '.git'), join(root, 'moved'));
  assert.deepEqual(await read(shas), first);
  assert.deepEqual(await read([shas[1]!]), new Map([[shas[1]!, first.get(shas[1]!)!]]));
});

test('counts are the same in any order and for a commit off the inspected line', async t => {
  const { root, shas } = await history(t);
  const side = git(root, ['rev-parse', 'side']);
  const expected = await commitMetadataReader(root)(shas);
  const shuffled = await commitMetadataReader(root)([shas[2]!, side, shas[0]!, shas[1]!]);
  for (const sha of shas) assert.equal(shuffled.get(sha)?.commitCount, expected.get(sha)?.commitCount, sha);
  for (const sha of shas) assert.equal(shuffled.get(sha)?.contributorCount, expected.get(sha)?.contributorCount, sha);
  assert.equal(shuffled.get(side)?.commitCount, 2);
  assert.equal(shuffled.get(side)?.contributorCount, 2);
});

test('a long first-parent history is counted in one pass', async t => {
  const root = await directory(t);
  git(root, ['init', '-q', '-b', 'main']);
  // One fast-import builds the history; a process per commit would take a minute.
  const stream = Array.from({ length: 300 }, (_, index) => [`commit refs/heads/main`, `committer Test <test@example.com> ${1_700_000_000 + index} +0000`,
    `data ${String(index).length}`, String(index), ''].join('\n')).join('\n');
  const imported = spawnSync('git', ['-C', root, 'fast-import', '--quiet'], { input: stream, encoding: 'utf8' });
  assert.equal(imported.status, 0, imported.stderr);
  const shas = git(root, ['rev-list', '--reverse', 'HEAD']).split('\n');
  const metadata = await commitMetadataReader(root)(shas);
  assert.deepEqual(shas.map(sha => metadata.get(sha)?.commitCount), shas.map((_, index) => index + 1));
});

test('a Git log read stops with the consumer error, the Git message trimmed to 4 KiB, or an incomplete record', async t => {
  const root = await directory(t);
  git(root, ['init', '-q', '-b', 'main']);
  git(root, ['commit', '-q', '--allow-empty', '-m', 'one']);
  const shas = [git(root, ['rev-parse', 'HEAD'])];
  const rows: string[][] = [];
  await readGitLog(root, ['--no-walk=unsorted', '--format=%H%x00%s'], shas, 2, fields => rows.push([...fields]));
  assert.deepEqual(rows, [[shas[0], 'one']]);
  const refused = new Error('consumer refused');
  await assert.rejects(readGitLog(root, ['--no-walk=unsorted', '--format=%H%x00%s'], shas, 2, () => { throw refused; }), error => error === refused);
  await assert.rejects(readGitLog(root, ['--bogus-option'], shas, 1, () => {}), /^Error: git log failed \(128\): .*bogus-option/s);
  await assert.rejects(readGitLog(root, ['--' + 'x'.repeat(10_000)], shas, 1, () => {}), (error: Error) => {
    assert.match(error.message, /^git log failed \(128\): /);
    assert.ok(error.message.length <= 'git log failed (128): '.length + 4096, String(error.message.length));
    return true;
  });
  await assert.rejects(readGitLog(root, ['--no-walk=unsorted', '--format=%H%x00%s'], shas, 4, () => {}), /Incomplete Git log record/);
  await readGitLog(root, ['--bogus-option'], ['not-an-id'], 1, () => assert.fail('Git must not run without a full commit ID'));
});
