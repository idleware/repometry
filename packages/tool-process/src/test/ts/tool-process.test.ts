import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { findExecutable, firstLine, runProcess } from '../../main/ts/index.js';
import { withCosts } from '../../main/ts/lint-costs.js';

const node = (script: string, request: { input?: string; timeoutMs?: number; maxOutputBytes?: number } = {}) =>
  runProcess(process.execPath, ['-e', script], { cwd: tmpdir(), timeoutMs: 10_000, maxOutputBytes: 1024 * 1024, ...request });

test('the process runner returns the exit code and output, and feeds the input', async () => {
  assert.deepEqual(await node('process.stdin.pipe(process.stdout); process.stderr.write("note"); process.exitCode = 3', { input: 'text' }),
    { exitCode: 3, stdout: 'text', stderr: 'note' });
  assert.deepEqual(await node('process.exit(0)', { input: 'x'.repeat(1024 * 1024) }), { exitCode: 0, stdout: '', stderr: '' });
});

test('the process runner keeps executable lookup without forwarding credentials', async t => {
  const previous = process.env.REPOMETRY_TEST_TOKEN;
  t.after(() => {
    if (previous === undefined) delete process.env.REPOMETRY_TEST_TOKEN;
    else process.env.REPOMETRY_TEST_TOKEN = previous;
  });
  process.env.REPOMETRY_TEST_TOKEN = 'fixture';
  const result = await node('console.log(JSON.stringify({ path: process.env.PATH, home: process.env.HOME, profile: process.env.USERPROFILE, token: process.env.REPOMETRY_TEST_TOKEN }))');
  const actual = JSON.parse(result.stdout);
  assert.equal(actual.path, process.env.PATH);
  assert.equal(actual.home, process.env.HOME);
  assert.equal(actual.profile, process.env.USERPROFILE);
  assert.equal(actual.token, undefined);
});

test('the process runner stops a process that runs too long or prints too much, and reports one that cannot start', async () => {
  await assert.rejects(node('setTimeout(() => {}, 10_000)', { timeoutMs: 1000 }), { message: 'timed out after 1 s' });
  await assert.rejects(node('process.stdout.write("x".repeat(3 * 1024 * 1024)); setTimeout(() => {}, 10_000)'), { message: 'printed more than 1 MiB' });
  await assert.rejects(runProcess(join(tmpdir(), 'repometry-missing-executable'), [], { cwd: tmpdir(), timeoutMs: 1000, maxOutputBytes: 1 }),
    { message: /^could not start: / });
});

test('executables are found on PATH in order, skipping files that cannot run', { skip: process.platform === 'win32' }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'repometry-path-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'tool'), '');
  const bin = await mkdtemp(join(root, 'bin-'));
  await writeFile(join(bin, 'tool'), '#!/bin/sh\n');
  await chmod(join(bin, 'tool'), 0o755);
  assert.equal(await findExecutable('tool', ['', root, bin].join(delimiter)), join(bin, 'tool'));
  assert.equal(await findExecutable('absent', bin), undefined);
  assert.equal(firstLine('', ' \n  second  \nthird'), 'second');
  assert.equal(firstLine('', '\n'), undefined);
});

test('an issue costs what its rule does, and one without a cost stays as the linter reported it', () => {
  const issue = (check: string) => ({ check, level: 'high' as const, message: check, path: 'a.js' });
  const result = { measurements: [], findings: [issue('eqeqeq'), issue('constructor')] };
  assert.deepEqual(withCosts(result, { costs: { eqeqeq: 5 } }).findings, [{ ...issue('eqeqeq'), effortMinutes: 5 }, issue('constructor')]);
  assert.deepEqual(withCosts(result, undefined), result);
});
