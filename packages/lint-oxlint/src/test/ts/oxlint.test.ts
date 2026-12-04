import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, stat, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { inspect } from '@repometry/cli';
import { sourceFiles } from '@repometry/core';
import type { FindingResult, Operation, PluginManifest, SourceFile } from '@repometry/core';
import { oxlintPlugin } from '../../main/ts/plugin.js';
import { findExecutable } from '@repometry/tool-process';
import type { ProcessRequest, ProcessResult, RunProcess } from '@repometry/tool-process';
import manifest from '../../main/ts/index.js';
import { lintOptions } from '@repometry/tool-process/internal/lint-costs.js';

const encoder = new TextEncoder();
const file = (path: string, text: string): SourceFile => ({ path, bytes: encoder.encode(text) });
type Call = { command: string; args: readonly string[]; request: ProcessRequest; tree?: Record<string, string> };

/** A runner that answers `--version` and then lints with the given result, recording each call and the folder it linted. */
function runner(lint: (directory: string) => ProcessResult | Promise<ProcessResult>, version: ProcessResult | Error = ok('Version: 1.94.0\n')) {
  const calls: Call[] = [];
  const run: RunProcess = async (command, args, request) => {
    const call: Call = { command, args, request };
    calls.push(call);
    if (args[0] === '--version') {
      if (version instanceof Error) throw version;
      return version;
    }
    call.tree = await tree(request.cwd);
    return lint(request.cwd);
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

const locate = async () => '/usr/local/bin/oxlint';

async function lintWith(run: RunProcess, files: readonly SourceFile[], root = tmpdir()) {
  const plugin = oxlintPlugin(run, locate);
  const created = await plugin.create(undefined, { root, matchesPath: () => true });
  const [operation] = created.operations as readonly Operation[];
  const diagnostics: string[] = [];
  const execute = () => Promise.resolve(operation!.execute({
    read: <T>(port: string, contract: { id: string }) => {
      assert.equal(port, 'files');
      assert.equal(contract.id, sourceFiles.id);
      return files as T;
    },
    emitDiagnostic: message => diagnostics.push(message),
  })) as Promise<FindingResult>;
  return { created, execute, diagnostics };
}

function report(directory: string, diagnostics: readonly object[]): string {
  return JSON.stringify({ diagnostics: diagnostics.map(entry => ({ ...entry, filename: 'filename' in entry ? entry.filename : join(directory, 'src/a.js') })),
    number_of_files: 2, number_of_rules: null, threads_count: 4, start_time: 0.01 });
}

test('the manifest is opt-in metadata: it needs oxlint on PATH and claims lintable files and oxlint configs', () => {
  assert.equal(manifest.id, 'oxlint');
  assert.equal(manifest.category, 'maintainability');
  assert.deepEqual(manifest.requires, { tools: ['oxlint'] });
  assert.ok(manifest.include?.includes('**/.oxlintrc.json'));
  assert.equal(manifest.optionsSchema, lintOptions);
});

test('oxlint lints a copy of the snapshot and its findings keep the rule, level and line range oxlint reports', async () => {
  const source = 'const a = 1;\ndebugger;\nconst b = `x\n${a}\n`;\n';
  let linted = '';
  const { run, calls } = runner(directory => {
    linted = directory;
    return ok(report(directory, [
      // Out of order, as oxlint's threads print them.
      { message: 'Unexpected `==`', code: 'eslint(eqeqeq)', severity: 'error', url: 'https://example.invalid', help: 'Use ===',
        labels: [{ span: { offset: 0, length: 5, line: 1, column: 1 } }], fixable: true },
      { message: 'A multi-line template', code: 'oxc(template)', severity: 'advice', labels: [{ span: { offset: 33, length: 9, line: 3, column: 11 } }] },
      { message: '`debugger` statement is not allowed', code: 'eslint(no-debugger)', severity: 'warning',
        labels: [{ label: 'here', span: { offset: 13, length: 9, line: 2, column: 1 } }] },
      { message: 'No location', code: 'typescript(no-location)', severity: 'warning' },
      { message: 'Unexpected token', severity: 'error', filename: join(directory, 'src/bad.js'), labels: [{ span: { offset: 4, length: 1, line: 1, column: 5 } }] },
      { message: 'Another parser complaint', severity: 'error', filename: join(directory, 'src/bad.js'), labels: [{ span: { offset: 9, length: 1, line: 2, column: 1 } }] },
      { message: 'A file Repometry did not give', code: 'eslint(no-debugger)', severity: 'warning', filename: join(directory, 'vendor/skip.js') },
      { message: 'Outside the folder', code: 'eslint(no-debugger)', severity: 'warning', filename: '/elsewhere/src/a.js' },
    ]), 1);
  });
  const files = [file('src/a.js', source), file('src/bad.js', 'let = ;\nlet = ;\n'), file('.oxlintrc.json', '{"rules":{"eqeqeq":"error"}}'),
    file('sub/.oxlintrc.jsonc', '{}')];
  const { created, execute } = await lintWith(run, files);
  assert.deepEqual((created as { tools?: object }).tools, { oxlint: '1.94.0' });
  const { findings, measurements } = await execute();
  assert.deepEqual(measurements, []);
  assert.deepEqual(findings, [
    { check: 'typescript(no-location)', level: 'medium', message: 'No location', path: 'src/a.js' },
    { check: 'eslint(eqeqeq)', level: 'high', message: 'Unexpected `==`', path: 'src/a.js', line: 1, endLine: 1 },
    { check: 'eslint(no-debugger)', level: 'medium', message: '`debugger` statement is not allowed', path: 'src/a.js', line: 2, endLine: 2 },
    { check: 'oxc(template)', level: 'unknown', message: 'A multi-line template', path: 'src/a.js', line: 3, endLine: 5 },
    { check: 'parse-error', level: 'high', message: 'Unexpected token', path: 'src/bad.js', line: 1, endLine: 1 },
  ]);
  const lint = calls[1]!;
  assert.equal(lint.command, '/usr/local/bin/oxlint');
  assert.deepEqual(lint.args, ['--format', 'json', '--no-error-on-unmatched-pattern', '.']);
  assert.deepEqual(lint.tree, Object.fromEntries(files.map(({ path, bytes }) => [path, new TextDecoder().decode(bytes)])));
  assert.equal(lint.request.timeoutMs, 300_000);
  assert.equal(lint.request.maxOutputBytes, 64 * 1024 * 1024);
  await assert.rejects(stat(linted), { code: 'ENOENT' });
});

test('relative file names map to repository paths and a span that ends a line stays on it', async () => {
  const { run } = runner(directory => ok(report(directory, [
    { message: 'Whole line', code: 'eslint(a)', severity: 'warning', filename: 'src/a.js', labels: [{ span: { offset: 0, length: 4, line: 1, column: 1 } }] },
    { message: 'Past the end', code: 'eslint(b)', severity: 'warning', filename: './src/a.js', labels: [{ span: { offset: 4, length: 100, line: 2, column: 1 } }] },
  ])));
  const { execute } = await lintWith(run, [file('src/a.js', 'abc\nd\ne')]);
  assert.deepEqual((await execute()).findings.map(({ check, line, endLine }) => [check, line, endLine]), [['eslint(a)', 1, 1], ['eslint(b)', 2, 3]]);
});

test('an empty report gives no findings', async () => {
  const { run } = runner(directory => ok(report(directory, [])));
  const { execute } = await lintWith(run, [file('src/a.js', 'export {};\n')]);
  assert.deepEqual(await execute(), { measurements: [], findings: [] });
});

test('empty or malformed output fails the operation with the reason', async () => {
  for (const [stdout, reason] of [['', 'oxlint printed output that is not a JSON report'], ['{"diagnostics": ', 'oxlint printed output that is not a JSON report'],
    ['{"files": []}', 'oxlint printed a JSON report without diagnostics']]) {
    const { run } = runner(() => ok(stdout!));
    const { execute } = await lintWith(run, [file('src/a.js', 'export {};\n')]);
    await assert.rejects(execute(), { message: reason });
  }
});

test('a failing oxlint names its exit code and first line of output, with paths inside the snapshot copy', async () => {
  const { run } = runner(directory => ok(`Failed to parse oxlint configuration file at ${join(directory, '.oxlintrc.json')}.\n\n  x details\n`, 1));
  const { execute } = await lintWith(run, [file('.oxlintrc.json', '{bad'), file('a.js', '')]);
  await assert.rejects(execute(), { message: 'oxlint exited with code 1: Failed to parse oxlint configuration file at .oxlintrc.json.' });

  const crashed = runner(() => ({ exitCode: 101, stdout: '', stderr: 'thread panicked\nmore\n' }));
  await assert.rejects((await lintWith(crashed.run, [file('a.js', '')])).execute(), { message: 'oxlint exited with code 101: thread panicked' });

  const silent = runner(() => ok('', 2));
  await assert.rejects((await lintWith(silent.run, [file('a.js', '')])).execute(), { message: 'oxlint exited with code 2 without output' });
});

test('a timeout or an output over the limit fails the operation and removes the copy', async () => {
  for (const reason of ['timed out after 300 s', 'printed more than 64 MiB']) {
    let linted = '';
    const { run } = runner(directory => {
      linted = directory;
      throw new Error(reason);
    });
    await assert.rejects((await lintWith(run, [file('a.js', '')])).execute(), { message: 'oxlint ' + reason });
    await assert.rejects(stat(linted), { code: 'ENOENT' });
  }
});

test('a failed version check records no tool version and fails the lint without running oxlint', async () => {
  for (const [version, reason] of [[new Error('timed out after 30 s'), 'oxlint --version timed out after 30 s'],
    [{ exitCode: 3, stdout: '', stderr: 'broken binding\n' }, 'oxlint --version exited with code 3: broken binding'],
    [ok('\n'), 'oxlint --version printed no version']] as const) {
    const { run, calls } = runner(() => assert.fail('oxlint should not lint'), version);
    const { created, execute } = await lintWith(run, [file('a.js', '')]);
    assert.equal((created as { tools?: object }).tools, undefined);
    await assert.rejects(execute(), { message: reason });
    assert.equal(calls.length, 1);
  }
  const missing = oxlintPlugin(runner(() => ok('')).run, async () => undefined);
  const created = await missing.create(undefined, { root: tmpdir() });
  await assert.rejects(Promise.resolve((created.operations[0] as Operation).execute({ read: <T>() => [] as T })), { message: 'oxlint is not on PATH' });
});

const oxlint = await findExecutable('oxlint');

async function repository(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'repometry-oxlint-'));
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

test('with oxlint on PATH, each commit of a range is linted from its own contents and configuration',
  { skip: oxlint === undefined && 'oxlint is not on PATH' }, async t => {
    const { root, commit } = await repository(t);
    const first = await commit({ 'src/a.js': 'debugger;\n', 'vendor/b.js': 'debugger;\n' });
    const second = await commit({ 'src/a.js': 'export const same = (a, b) => a == b;\n', '.oxlintrc.json': '{"rules":{"eqeqeq":"error"}}' });
    // The working tree differs from both commits; only the inspected snapshot counts.
    await writeFile(join(root, 'src/a.js'), 'debugger;\ndebugger;\n');
    const output = join(root, '.repometry');
    const rows = async (revision: string) => {
      const inspected = await inspect({ directory: root, output, source: { revision }, exclude: ['vendor'], plugins: [manifest as PluginManifest] });
      assert.deepEqual(inspected.diagnostics, []);
      const plugin = (inspected.appliedConfig.plugins as { id: string; tools: Record<string, string> }[]).find(({ id }) => id === 'oxlint');
      assert.match(plugin?.tools.oxlint ?? '', /^\d+\.\d+\.\d+/);
      return inspected.findings?.map(({ tool, rule, level, path, line, endLine }) => [tool, rule, level, path, line, endLine]);
    };
    assert.deepEqual(await rows(first), [['oxlint', 'eslint(no-debugger)', 'medium', 'src/a.js', 1, 1]]);
    assert.deepEqual(await rows(second), [['oxlint', 'eslint(eqeqeq)', 'high', 'src/a.js', 1, 1]]);
  });
