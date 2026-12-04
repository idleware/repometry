import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { inspect } from '@repometry/cli';
import { sourceFiles } from '@repometry/core';
import type { FindingResult, Operation, PluginManifest, SourceFile } from '@repometry/core';
import { findExecutable } from '@repometry/tool-process';
import type { ProcessRequest, ProcessResult, RunProcess } from '@repometry/tool-process';
import { shellcheckPlugin } from '../../main/ts/plugin.js';
import manifest from '../../main/ts/index.js';
import { lintOptions } from '@repometry/tool-process/internal/lint-costs.js';

const encoder = new TextEncoder();
const file = (path: string, text: string): SourceFile => ({ path, bytes: encoder.encode(text) });
const fixture = (name: string) => readFile(new URL('../../../../src/test/fixtures/' + name, import.meta.url), 'utf8');

/** A snapshot and the report `shellcheck --format=json1 -- lib/helpers.bash lib/noshebang.sh scripts/broken.sh scripts/deploy.sh` printed for it. */
const snapshot = Object.entries(JSON.parse(await fixture('shellcheck-snapshot.json')) as Record<string, string>).map(([path, text]) => file(path, text));
const recorded = await fixture('shellcheck-json1-report.json');
/** What shellcheck 0.11.0 prints for `--version`. */
const versionOutput = 'ShellCheck - shell script analysis tool\nversion: 0.11.0\nlicense: GNU General Public License, version 3\nwebsite: https://www.shellcheck.net\n';

type Call = { command: string; args: readonly string[]; request: ProcessRequest; tree?: Record<string, string> };

/** A runner that answers `--version` and then lints with the given result, recording each call and the folder it linted. */
function runner(lint: (directory: string, call: Call) => ProcessResult | Promise<ProcessResult>, version: ProcessResult | Error = ok(versionOutput)) {
  const calls: Call[] = [];
  const run: RunProcess = async (command, args, request) => {
    const call: Call = { command, args, request };
    calls.push(call);
    if (args[0] === '--version') {
      if (version instanceof Error) throw version;
      return version;
    }
    call.tree = await tree(request.cwd);
    return lint(request.cwd, call);
  };
  return { run, calls };
}

function ok(stdout: string, exitCode = 0): ProcessResult {
  return { exitCode, stdout, stderr: '' };
}

async function tree(directory: string, base = directory): Promise<Record<string, string>> {
  const entries: Record<string, string> = {};
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) Object.assign(entries, await tree(path, base));
    else entries[relative(base, path).split('\\').join('/')] = await readFile(path, 'utf8');
  }
  return entries;
}

const locate = async () => '/opt/homebrew/bin/shellcheck';

async function lintWith(run: RunProcess, files: readonly SourceFile[], root = tmpdir()) {
  const plugin = shellcheckPlugin(run, locate);
  const created = await plugin.create(undefined, { root, matchesPath: () => true });
  const [operation] = created.operations as readonly Operation[];
  const execute = () => Promise.resolve(operation!.execute({
    read: <T>(port: string, contract: { id: string }) => {
      assert.equal(port, 'files');
      assert.equal(contract.id, sourceFiles.id);
      return files as T;
    },
  })) as Promise<FindingResult>;
  return { created, execute };
}

const comment = (path: string, code: number, level: string, message: string, line = 1, endLine = line, column = 1) =>
  ({ file: path, line, endLine, column, endColumn: column + 1, level, code, message, fix: null });

test('the manifest is opt-in metadata: it needs shellcheck on PATH, runs on clones and claims Bash scripts and shellcheck configs', () => {
  assert.equal(manifest.id, 'shellcheck');
  assert.equal(manifest.category, 'maintainability');
  assert.deepEqual(manifest.requires, { tools: ['shellcheck'] });
  assert.deepEqual(manifest.include, ['**/*.{sh,bash}', '**/.shellcheckrc', '**/shellcheckrc']);
  assert.equal(manifest.optionsSchema, lintOptions);
});

test('shellcheck lints a copy of the snapshot with its .shellcheckrc, and a recorded report maps codes, levels and line ranges', async () => {
  let linted = '';
  const { run, calls } = runner(directory => {
    linted = directory;
    return ok(recorded, 1);
  });
  const { created, execute } = await lintWith(run, snapshot);
  assert.deepEqual((created as { tools?: object }).tools, { shellcheck: '0.11.0' });
  const { findings, measurements } = await execute();
  assert.deepEqual(measurements, []);
  assert.deepEqual(findings, [
    { check: 'SC2148', level: 'high', message: "Tips depend on target shell and yours is unknown. Add a shebang or a 'shell' directive.",
      path: 'lib/noshebang.sh', line: 1, endLine: 1 },
    { check: 'SC1073', level: 'high', message: "Couldn't parse this if expression. Fix to allow more checks.", path: 'scripts/broken.sh', line: 2, endLine: 2 },
    { check: 'SC1072', level: 'high', message: 'Unexpected keyword/token. Fix any mentioned problems and try again.', path: 'scripts/broken.sh', line: 2, endLine: 2 },
    { check: 'SC2034', level: 'medium', message: 'unused appears unused. Verify use (or export if used externally).', path: 'scripts/deploy.sh', line: 3, endLine: 3 },
    { check: 'SC2086', level: 'low', message: 'Double quote to prevent globbing and word splitting.', path: 'scripts/deploy.sh', line: 4, endLine: 4 },
    { check: 'SC2005', level: 'low', message: "Useless echo? Instead of 'echo $(cmd)', just use 'cmd'.", path: 'scripts/deploy.sh', line: 5, endLine: 5 },
    { check: 'SC2006', level: 'low', message: 'Use $(...) notation instead of legacy backticks `...`.', path: 'scripts/deploy.sh', line: 5, endLine: 5 },
    { check: 'SC2046', level: 'medium', message: 'Quote this to prevent word splitting.', path: 'scripts/deploy.sh', line: 5, endLine: 5 },
    { check: 'SC2016', level: 'low', message: "Expressions don't expand in single quotes, use double quotes for that.", path: 'scripts/deploy.sh', line: 6, endLine: 7 },
    { check: 'SC2086', level: 'low', message: 'Double quote to prevent globbing and word splitting.', path: 'scripts/deploy.sh', line: 8, endLine: 8 },
    { check: 'SC2154', level: 'medium', message: 'mode is referenced but not assigned.', path: 'scripts/deploy.sh', line: 8, endLine: 8 },
  ]);
  assert.equal(calls.length, 2);
  const lint = calls[1]!;
  assert.equal(lint.command, '/opt/homebrew/bin/shellcheck');
  // The configuration file is copied, not linted.
  assert.deepEqual(lint.args, ['--format=json1', '--', 'lib/helpers.bash', 'lib/noshebang.sh', 'scripts/broken.sh', 'scripts/deploy.sh']);
  assert.deepEqual(lint.tree, Object.fromEntries(snapshot.map(({ path, bytes }) => [path, new TextDecoder().decode(bytes)])));
  assert.equal(lint.request.cwd, linted);
  assert.equal(lint.request.timeoutMs, 300_000);
  assert.equal(lint.request.maxOutputBytes, 64 * 1024 * 1024);
  await assert.rejects(stat(linted), { code: 'ENOENT' });
});

test('levels outside error, warning, info and style are unknown, and comments shellcheck was not asked about are dropped', async () => {
  const { run } = runner(directory => ok(JSON.stringify({ comments: [
    comment('a.sh', 9999, 'fatal', 'A level shellcheck does not have'),
    comment('./a.sh', 2086, 'style', 'Relative to the folder', 2),
    comment(join(directory, 'a.sh'), 2034, 'warning', 'Absolute inside the folder', 3),
    comment('vendor/b.sh', 2086, 'info', 'A file Repometry did not give'),
    comment('/elsewhere/a.sh', 2086, 'info', 'Outside the folder'),
    comment('shellcheckrc', 2086, 'info', 'The configuration file'),
    { file: 'a.sh', level: 'error', code: 1000, message: 'No line' },
    { file: 'a.sh', line: 4, endLine: 2, level: 'error', code: 1001, message: 'End before start' },
    { file: 'a.sh', line: 1, level: 'error', code: 'SC1', message: 'A code that is not a number' },
    { file: 'a.sh', line: 1, level: 'error', code: 1002, message: '' },
    'not a comment',
  ] })));
  const { execute } = await lintWith(run, [file('a.sh', 'echo\n'), file('shellcheckrc', 'disable=all\n')]);
  assert.deepEqual((await execute()).findings, [
    { check: 'SC1000', level: 'high', message: 'No line', path: 'a.sh' },
    { check: 'SC9999', level: 'unknown', message: 'A level shellcheck does not have', path: 'a.sh', line: 1, endLine: 1 },
    { check: 'SC2086', level: 'low', message: 'Relative to the folder', path: 'a.sh', line: 2, endLine: 2 },
    { check: 'SC2034', level: 'medium', message: 'Absolute inside the folder', path: 'a.sh', line: 3, endLine: 3 },
    { check: 'SC1001', level: 'high', message: 'End before start', path: 'a.sh', line: 4, endLine: 4 },
  ]);
});

test('a message naming the snapshot copy names the repository path instead', async () => {
  const { run } = runner(directory => ok(JSON.stringify({ comments: [
    comment('a.sh', 1134, 'error', `Failed to process ${join(directory, '.shellcheckrc')}, line 1: Expected '=' after directive key.`),
  ] }), 1));
  const { execute } = await lintWith(run, [file('a.sh', '#!/bin/sh\n'), file('.shellcheckrc', 'bogus\n')]);
  assert.deepEqual((await execute()).findings.map(({ message }) => message), ["Failed to process .shellcheckrc, line 1: Expected '=' after directive key."]);
});

test('a snapshot without scripts does not run shellcheck, and many scripts run in batches that fit a command line', async () => {
  const idle = runner(() => assert.fail('shellcheck should not lint'));
  assert.deepEqual(await (await lintWith(idle.run, [file('.shellcheckrc', 'disable=all\n')])).execute(), { measurements: [], findings: [] });
  assert.deepEqual(await (await lintWith(idle.run, [])).execute(), { measurements: [], findings: [] });
  assert.equal(idle.calls.length, 2);

  const files = Array.from({ length: 600 }, (_, index) => file(`${'deep/'.repeat(15)}script-${String(index).padStart(3, '0')}.sh`, 'echo $1\n'));
  const { run, calls } = runner((_directory, call) => ok(JSON.stringify({ comments: call.args.slice(2).map(path => comment(path, 2086, 'info', 'Quote')) }), 1));
  const { findings } = await (await lintWith(run, [...files].reverse())).execute();
  const lints = calls.slice(1);
  // 88 characters and a space per file: 269 files per run.
  assert.deepEqual(lints.map(({ args }) => args.length - 2), [269, 269, 62]);
  for (const { args } of lints) {
    assert.deepEqual(args.slice(0, 2), ['--format=json1', '--']);
    assert.ok(args.slice(2).join(' ').length <= 24_000);
  }
  assert.deepEqual(lints.flatMap(({ args }) => args.slice(2)), files.map(({ path }) => path));
  assert.deepEqual(findings.map(({ path }) => path), files.map(({ path }) => path));
});

test('empty or malformed output fails the operation with the reason', async () => {
  for (const [stdout, reason] of [['', 'shellcheck printed output that is not a JSON report'], ['{"comments": ', 'shellcheck printed output that is not a JSON report'],
    ['[]', 'shellcheck printed a JSON report without comments'], ['{"comments": {}}', 'shellcheck printed a JSON report without comments']]) {
    const { run } = runner(() => ok(stdout!));
    await assert.rejects((await lintWith(run, [file('a.sh', '')])).execute(), { message: reason });
  }
});

test('a failing shellcheck names its exit code and first line of output, with paths inside the snapshot copy', async () => {
  const unreadable = runner(directory => ({ exitCode: 2, stdout: '{"comments":[]}', stderr: `a.sh: ${join(directory, 'a.sh')}: openBinaryFile: does not exist\n` }));
  await assert.rejects((await lintWith(unreadable.run, [file('a.sh', '')])).execute(), { message: 'shellcheck exited with code 2: a.sh: a.sh: openBinaryFile: does not exist' });

  const usage = runner(() => ({ exitCode: 3, stdout: '', stderr: "unrecognized option `--format=json1'\n\nUsage: shellcheck [OPTIONS...] FILES...\n" }));
  await assert.rejects((await lintWith(usage.run, [file('a.sh', '')])).execute(), { message: "shellcheck exited with code 3: unrecognized option `--format=json1'" });

  const silent = runner(() => ok('', 4));
  await assert.rejects((await lintWith(silent.run, [file('a.sh', '')])).execute(), { message: 'shellcheck exited with code 4 without output' });

  const garbled = runner(() => ({ exitCode: 1, stdout: 'In a.sh line 1:\n', stderr: '' }));
  await assert.rejects((await lintWith(garbled.run, [file('a.sh', '')])).execute(), { message: 'shellcheck exited with code 1: In a.sh line 1:' });
});

test('a timeout or an output over the limit fails the operation and removes the copy', async () => {
  for (const reason of ['timed out after 300 s', 'printed more than 64 MiB']) {
    let linted = '';
    const { run } = runner(directory => {
      linted = directory;
      throw new Error(reason);
    });
    await assert.rejects((await lintWith(run, [file('a.sh', '')])).execute(), { message: 'shellcheck ' + reason });
    await assert.rejects(stat(linted), { code: 'ENOENT' });
  }
});

test('files outside the snapshot folder are not written', async () => {
  const { run, calls } = runner(() => ok('{"comments":[]}'));
  await (await lintWith(run, [file('../escape.sh', 'echo\n'), file('a.sh', 'echo\n')])).execute();
  assert.deepEqual(calls[1]!.tree, { 'a.sh': 'echo\n' });
  assert.deepEqual(calls[1]!.args.slice(2), ['a.sh']);
});

test('a failed version check records no tool version and fails the lint without running shellcheck', async () => {
  for (const [version, reason] of [[new Error('timed out after 30 s'), 'shellcheck --version timed out after 30 s'],
    [{ exitCode: 1, stdout: '', stderr: 'dyld: Library not loaded\n' }, 'shellcheck --version exited with code 1: dyld: Library not loaded'],
    [ok('ShellCheck\n'), 'shellcheck --version printed no version']] as const) {
    const { run, calls } = runner(() => assert.fail('shellcheck should not lint'), version);
    const { created, execute } = await lintWith(run, [file('a.sh', '')]);
    assert.equal((created as { tools?: object }).tools, undefined);
    await assert.rejects(execute(), { message: reason });
    assert.equal(calls.length, 1);
  }
  const missing = shellcheckPlugin(runner(() => ok('')).run, async () => undefined);
  const created = await missing.create(undefined, { root: tmpdir() });
  await assert.rejects(Promise.resolve((created.operations[0] as Operation).execute({ read: <T>() => [] as T })), { message: 'shellcheck is not on PATH' });
});

const shellcheck = await findExecutable('shellcheck');

async function repository(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'repometry-shellcheck-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, encoding: 'utf8' }).trim();
  git('init', '--quiet');
  const commit = async (files: Readonly<Record<string, string>>) => {
    for (const [path, text] of Object.entries(files)) {
      await mkdir(join(root, path, '..'), { recursive: true });
      await writeFile(join(root, path), text);
    }
    git('add', '--all');
    git('commit', '--quiet', '-m', 'change');
    return git('rev-parse', 'HEAD');
  };
  return { root, commit };
}

test('with shellcheck on PATH, each commit is linted from its own contents and .shellcheckrc',
  { skip: shellcheck === undefined && 'shellcheck is not on PATH' }, async t => {
    const { root, commit } = await repository(t);
    const first = await commit({ 'scripts/a.sh': '#!/bin/sh\necho $1\n', 'vendor/b.sh': '#!/bin/sh\necho $1\n' });
    const second = await commit({ 'scripts/a.sh': '#!/bin/bash\necho $1\nunused=1\n', 'scripts/.shellcheckrc': 'disable=SC2086\n' });
    // The working tree differs from both commits; only the inspected snapshot counts.
    await writeFile(join(root, 'scripts/a.sh'), 'if then\n');
    await rm(join(root, 'scripts/.shellcheckrc'));
    const output = join(root, '.repometry');
    const rows = async (revision: string) => {
      const inspected = await inspect({ directory: root, output, source: { revision }, exclude: ['vendor'], plugins: [manifest as PluginManifest] });
      assert.deepEqual(inspected.diagnostics, []);
      const plugin = (inspected.appliedConfig.plugins as { id: string; tools: Record<string, string> }[]).find(({ id }) => id === 'shellcheck');
      assert.match(plugin?.tools.shellcheck ?? '', /^\d+\.\d+\.\d+/);
      return inspected.findings?.map(({ tool, rule, category, level, path, line, endLine }) => [tool, rule, category, level, path, line, endLine]);
    };
    assert.deepEqual(await rows(first), [['shellcheck', 'SC2086', 'lint', 'low', 'scripts/a.sh', 2, 2]]);
    assert.deepEqual(await rows(second), [['shellcheck', 'SC2034', 'lint', 'medium', 'scripts/a.sh', 3, 3]]);
  });
