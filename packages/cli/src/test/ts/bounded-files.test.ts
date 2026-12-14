import assert from 'node:assert/strict';
import { constants as bufferLimits } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { mkdtemp, realpath, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { maxSourceBytes } from '@repometry/core/internal/model/source.js';
import { test } from 'node:test';
import { FileLimitError, importString, readBoundedFile, readTextImport } from '../../main/ts/api/files/bounded.js';

test('file bounds are enforced before loading, and source reads remain in the checkout', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'repometry-bounds-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'source.txt');
  await writeFile(file, 'data');
  assert.equal((await readBoundedFile(file, 4, root)).toString(), 'data');
  await assert.rejects(readBoundedFile(file, 3, root), FileLimitError);
  await assert.rejects(readBoundedFile(root, 4, root), /regular file|EISDIR|EPERM/);
  if (process.platform !== 'win32') {
    const link = join(root, 'link.txt');
    await symlink(file, link);
    await assert.rejects(readBoundedFile(link, 4, root));
    assert.equal((await readBoundedFile(link, 4)).toString(), 'data');
  }
});

test('an oversized source produces a partial inspection and leaves other source metrics available', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'repometry-large-source-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const large = join(root, 'large.js');
  await writeFile(large, 'export const large = 1;\n');
  await truncate(large, maxSourceBytes + 1);
  await writeFile(join(root, 'small.js'), 'export const small = 1;\n');
  const cli = resolve('../repometry/target/main/ts/cli/main.js');
  const invoke = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8' });
  const result = invoke('analyze', '--working-tree', '--no-config');
  assert.equal(result.status, 2, result.stderr);
  const summary = JSON.parse(result.stdout);
  assert.equal(summary.status, 'partial');
  assert.deepEqual(summary.scope, { files: 2, parsed: 1 });
  const detail = invoke('show', summary.subject.id);
  assert.equal(detail.status, 0, detail.stderr);
  const { diagnostics } = JSON.parse(detail.stdout);
  assert.ok(diagnostics.some((item: { path?: string; state: string; message: string }) =>
    item.path === 'large.js' && item.state === 'partial' && /larger than 32 MiB/.test(item.message)));
});

test('a text import too large for a string fails with the advice to split it, before any of it is read', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'repometry-import-limit-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const small = join(root, 'small.lcov');
  const large = join(root, 'large.lcov');
  await writeFile(small, 'TN:\n');
  await writeFile(large, '');
  await truncate(large, 3 * bufferLimits.MAX_STRING_LENGTH + 1);
  assert.equal((await readTextImport(small)).toString(), 'TN:\n');
  await assert.rejects(readTextImport(large), (error: Error) => {
    assert.equal(error.message, `${large} exceeds Node.js’s maximum string size. Reduce or split the input and rerun the analysis.`);
    assert.ok(error.cause instanceof FileLimitError);
    return true;
  });
  await assert.rejects(readTextImport(join(root, 'missing.lcov')), { code: 'ENOENT' });
});

test('a decoding failure from a string size limit is reported as an import limit and any other failure is passed on', () => {
  const tooLong = Object.assign(new Error('Cannot create a string longer than 0x1fffffe8 characters'), { code: 'ERR_STRING_TOO_LONG' });
  assert.equal(importString('input', () => 'text'), 'text');
  for (const limit of [tooLong, new RangeError('Invalid string length')]) {
    assert.throws(() => importString('input', () => { throw limit; }), (error: Error) => {
      assert.match(error.message, /^input exceeds Node\.js’s maximum string size/);
      assert.equal(error.cause, limit);
      return true;
    });
  }
  const other = new RangeError('Invalid array length');
  assert.throws(() => importString('input', () => { throw other; }), error => error === other);
});
