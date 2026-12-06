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
import { actionlintPlugin } from '../../main/ts/plugin.js';
import manifest from '../../main/ts/index.js';
import { lintOptions } from '@repometry/tool-process/internal/lint-costs.js';

const encoder = new TextEncoder();
const file = (path: string, text: string): SourceFile => ({ path, bytes: encoder.encode(text) });
const fixture = (name: string) => readFile(new URL('../../../../src/test/fixtures/' + name, import.meta.url), 'utf8');

/**
 * A snapshot and the report actionlint 1.7.12 printed for it with
 * `-format '{{json .}}' -no-color -shellcheck= -pyflakes= -config-file .github/actionlint.yaml .github/workflows/broken.yaml .github/workflows/ci.yml`.
 */
const snapshot = Object.entries(JSON.parse(await fixture('actionlint-snapshot.json')) as Record<string, string>).map(([path, text]) => file(path, text));
const recorded = await fixture('actionlint-json-report.json');
/** What actionlint 1.7.12 from Homebrew prints for `--version`. */
const versionOutput = '1.7.12\ninstalled from Homebrew\nbuilt with go1.26.3 compiler for darwin/arm64\n';
const flags = ['-format', '{{json .}}', '-no-color', '-shellcheck=', '-pyflakes='];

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

const locate = async () => '/opt/homebrew/bin/actionlint';

async function lintWith(run: RunProcess, files: readonly SourceFile[], options?: { costs: Record<string, number> }) {
  const plugin = actionlintPlugin(run, locate);
  const created = await plugin.create(options, { root: tmpdir(), matchesPath: () => true });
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

const error = (filepath: string, kind: string, message: string, line = 1, column = 1) =>
  ({ message, filepath, line, column, kind, snippet: '', end_column: column + 1 });

const workflow = (path = '.github/workflows/ci.yml') => file(path, 'on: push\n');

test('the manifest is opt-in metadata: it needs actionlint on PATH, takes linter costs and claims workflows and actionlint configs', () => {
  assert.equal(manifest.id, 'actionlint');
  assert.equal(manifest.category, 'maintainability');
  assert.deepEqual(manifest.requires, { tools: ['actionlint'] });
  assert.deepEqual(manifest.include, ['.github/workflows/*.{yml,yaml}', '.github/actionlint.{yml,yaml}']);
  assert.equal(manifest.optionsSchema, lintOptions);
});

test('actionlint lints the workflows of a snapshot copy with its config, and a recorded report maps kinds and lines at medium', async () => {
  let linted = '';
  const { run, calls } = runner(directory => {
    linted = directory;
    return ok(recorded, 1);
  });
  const { created, execute } = await lintWith(run, snapshot);
  assert.deepEqual((created as { tools?: object }).tools, { actionlint: '1.7.12' });
  const { findings, measurements } = await execute();
  assert.deepEqual(measurements, []);
  assert.deepEqual(findings, [
    { check: 'syntax-check', level: 'medium', message: 'expecting a single ${{...}} expression or float number literal, but found plain text node',
      path: '.github/workflows/broken.yaml', line: 6, endLine: 6 },
    { check: 'shell-name', level: 'medium', message: 'shell name "bashh" is invalid. available names are "bash", "cmd", "powershell", "pwsh", "python", "sh"',
      path: '.github/workflows/broken.yaml', line: 9, endLine: 9 },
    { check: 'action', level: 'medium',
      message: 'the runner of "actions/checkout@v2" action is too old to run on GitHub Actions. update the action\'s version to fix this issue',
      path: '.github/workflows/ci.yml', line: 7, endLine: 7 },
    { check: 'expression', level: 'medium', message: '"github.event.issue.title" is potentially untrusted. avoid using it directly in inline scripts. '
      + 'instead, pass it through an environment variable. see https://docs.github.com/en/actions/reference/security/secure-use'
      + '#good-practices-for-mitigating-script-injection-attacks for more details', path: '.github/workflows/ci.yml', line: 9, endLine: 9 },
    { check: 'expression', level: 'medium', message: 'property "missing" is not defined in object type {}', path: '.github/workflows/ci.yml', line: 10, endLine: 10 },
  ]);
  assert.equal(calls.length, 2);
  const lint = calls[1]!;
  assert.equal(lint.command, '/opt/homebrew/bin/actionlint');
  // The configuration file is named, not linted.
  assert.deepEqual(lint.args, [...flags, '-config-file', '.github/actionlint.yaml', '.github/workflows/broken.yaml', '.github/workflows/ci.yml']);
  assert.deepEqual(lint.tree, Object.fromEntries(snapshot.map(({ path, bytes }) => [path, new TextDecoder().decode(bytes)])));
  assert.equal(lint.request.cwd, linted);
  assert.equal(lint.request.timeoutMs, 300_000);
  assert.equal(lint.request.maxOutputBytes, 64 * 1024 * 1024);
  await assert.rejects(stat(linted), { code: 'ENOENT' });
});

test('actionlint.yaml wins over actionlint.yml as actionlint prefers it, and without a config none is named', async () => {
  const both = runner(() => ok('[]'));
  await (await lintWith(both.run, [workflow(), file('.github/actionlint.yml', ''), file('.github/actionlint.yaml', '')])).execute();
  assert.deepEqual(both.calls[1]!.args, [...flags, '-config-file', '.github/actionlint.yaml', '.github/workflows/ci.yml']);
  const yml = runner(() => ok('[]'));
  await (await lintWith(yml.run, [workflow(), file('.github/actionlint.yml', '')])).execute();
  assert.deepEqual(yml.calls[1]!.args, [...flags, '-config-file', '.github/actionlint.yml', '.github/workflows/ci.yml']);
  const none = runner(() => ok('[]'));
  await (await lintWith(none.run, [workflow('.github/workflows/b.yaml'), workflow()])).execute();
  assert.deepEqual(none.calls[1]!.args, [...flags, '.github/workflows/b.yaml', '.github/workflows/ci.yml']);
});

test('configured costs price issues by kind, and errors actionlint was not asked about are dropped', async () => {
  const { run } = runner(directory => ok(JSON.stringify([
    error('.github/workflows/ci.yml', 'expression', 'Second column', 2, 9),
    error('./.github/workflows/ci.yml', 'syntax-check', 'Relative to the folder', 2, 3),
    error(join(directory, '.github/workflows/ci.yml'), 'action', 'Absolute inside the folder', 1),
    { message: 'No line', filepath: '.github/workflows/ci.yml', kind: 'syntax-check' },
    error('.github/workflows/other.yml', 'expression', 'A file Repometry did not give'),
    error('/elsewhere/ci.yml', 'expression', 'Outside the folder'),
    error('.github/actionlint.yaml', 'config', 'The configuration file'),
    error('.github/workflows/ci.yml', '', 'No kind'),
    error('.github/workflows/ci.yml', 'expression', ''),
    'not an error',
  ]), 1));
  const { execute } = await lintWith(run, [workflow(), file('.github/actionlint.yaml', '')], { costs: { expression: 15 } });
  assert.deepEqual((await execute()).findings, [
    { check: 'syntax-check', level: 'medium', message: 'No line', path: '.github/workflows/ci.yml' },
    { check: 'action', level: 'medium', message: 'Absolute inside the folder', path: '.github/workflows/ci.yml', line: 1, endLine: 1 },
    { check: 'syntax-check', level: 'medium', message: 'Relative to the folder', path: '.github/workflows/ci.yml', line: 2, endLine: 2 },
    { check: 'expression', level: 'medium', message: 'Second column', path: '.github/workflows/ci.yml', line: 2, endLine: 2, effortMinutes: 15 },
  ]);
});

test('a message naming the snapshot copy names the repository path instead', async () => {
  const { run } = runner(directory => ok(JSON.stringify([error('.github/workflows/ci.yml', 'syntax-check', `could not read ${join(directory, '.github/workflows/ci.yml')}`)]), 1));
  const { execute } = await lintWith(run, [workflow()]);
  assert.deepEqual((await execute()).findings.map(({ message }) => message), ['could not read .github/workflows/ci.yml']);
});

test('a snapshot with only actionlint configs, or no files, does not run actionlint', async () => {
  const idle = runner(() => assert.fail('actionlint should not lint'));
  assert.deepEqual(await (await lintWith(idle.run, [file('.github/actionlint.yaml', '')])).execute(), { measurements: [], findings: [] });
  assert.deepEqual(await (await lintWith(idle.run, [])).execute(), { measurements: [], findings: [] });
  assert.equal(idle.calls.length, 2);
});

test('empty or malformed output fails the operation with the reason', async () => {
  for (const [stdout, reason] of [['', 'actionlint printed output that is not a JSON report'], ['[{"message": ', 'actionlint printed output that is not a JSON report'],
    ['{}', 'actionlint printed a JSON report that is not a list of errors']]) {
    const { run } = runner(() => ok(stdout!));
    await assert.rejects((await lintWith(run, [workflow()])).execute(), { message: reason });
  }
});

test('a failing actionlint names its exit code and first line of output, with paths inside the snapshot copy', async () => {
  // What actionlint 1.7.12 prints for a config it cannot parse.
  const config = runner(() => ({ exitCode: 3, stdout: '', stderr: 'could not parse config file ".github/actionlint.yaml": yaml: line 1: did not find expected node content\n' }));
  await assert.rejects((await lintWith(config.run, [workflow(), file('.github/actionlint.yaml', 'bogus: [\n')])).execute(),
    { message: 'actionlint exited with code 3: could not parse config file ".github/actionlint.yaml": yaml: line 1: did not find expected node content' });

  const unreadable = runner(directory => ({ exitCode: 2, stdout: '', stderr: `could not read "${join(directory, '.github/workflows/ci.yml')}"\n` }));
  await assert.rejects((await lintWith(unreadable.run, [workflow()])).execute(), { message: 'actionlint exited with code 2: could not read ".github/workflows/ci.yml"' });

  const garbled = runner(() => ({ exitCode: 1, stdout: '.github/workflows/ci.yml:1:1: oops [syntax-check]\n', stderr: '' }));
  await assert.rejects((await lintWith(garbled.run, [workflow()])).execute(),
    { message: 'actionlint exited with code 1: .github/workflows/ci.yml:1:1: oops [syntax-check]' });
});

test('a timeout or an output over the limit fails the operation and removes the copy', async () => {
  for (const reason of ['timed out after 300 s', 'printed more than 64 MiB']) {
    let linted = '';
    const { run } = runner(directory => {
      linted = directory;
      throw new Error(reason);
    });
    await assert.rejects((await lintWith(run, [workflow()])).execute(), { message: 'actionlint ' + reason });
    await assert.rejects(stat(linted), { code: 'ENOENT' });
  }
});

test('files outside the snapshot folder are not written', async () => {
  const { run, calls } = runner(() => ok('[]'));
  await (await lintWith(run, [file('../escape.yml', 'on: push\n'), workflow()])).execute();
  assert.deepEqual(calls[1]!.tree, { '.github/workflows/ci.yml': 'on: push\n' });
  assert.deepEqual(calls[1]!.args.slice(flags.length), ['.github/workflows/ci.yml']);
});

test('a failed version check records no tool version and fails the lint without running actionlint', async () => {
  for (const [version, reason] of [[new Error('timed out after 30 s'), 'actionlint --version timed out after 30 s'],
    [{ exitCode: 1, stdout: '', stderr: 'dyld: Library not loaded\n' }, 'actionlint --version exited with code 1: dyld: Library not loaded'],
    [ok('actionlint\n'), 'actionlint --version printed no version']] as const) {
    const { run, calls } = runner(() => assert.fail('actionlint should not lint'), version);
    const { created, execute } = await lintWith(run, [workflow()]);
    assert.equal((created as { tools?: object }).tools, undefined);
    await assert.rejects(execute(), { message: reason });
    assert.equal(calls.length, 1);
  }
  const missing = actionlintPlugin(runner(() => ok('')).run, async () => undefined);
  const created = await missing.create(undefined, { root: tmpdir() });
  await assert.rejects(Promise.resolve((created.operations[0] as Operation).execute({ read: <T>() => [] as T })), { message: 'actionlint is not on PATH' });
});

const actionlint = await findExecutable('actionlint');

async function repository(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'repometry-actionlint-'));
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

test('with actionlint on PATH, each commit is linted from its own workflows and actionlint.yml',
  { skip: actionlint === undefined && 'actionlint is not on PATH' }, async t => {
    const { root, commit } = await repository(t);
    const first = await commit({ '.github/workflows/ci.yml': 'on: push\njobs:\n  a:\n    runs-on: linux-arm\n    steps:\n      - run: echo "${{ matrix.missing }}"\n' });
    const second = await commit({ '.github/actionlint.yml': 'self-hosted-runner:\n  labels: [linux-arm]\n' });
    // The working tree differs from both commits; only the inspected snapshot counts.
    await writeFile(join(root, '.github/workflows/ci.yml'), 'on: [\n');
    await rm(join(root, '.github/actionlint.yml'));
    const output = join(root, '.repometry');
    const rows = async (revision: string) => {
      const inspected = await inspect({ directory: root, output, source: { revision }, plugins: [manifest as PluginManifest] });
      assert.deepEqual(inspected.diagnostics, []);
      const plugin = (inspected.appliedConfig.plugins as { id: string; tools: Record<string, string> }[]).find(({ id }) => id === 'actionlint');
      assert.match(plugin?.tools.actionlint ?? '', /^\d+\.\d+\.\d+/);
      // @repometry/actions-security, when listed, reports on the same workflows.
      return inspected.findings?.filter(({ tool }) => tool === 'actionlint')
        .map(({ tool, rule, category, level, path, line, endLine }) => [tool, rule, category, level, path, line, endLine]);
    };
    assert.deepEqual(await rows(first), [
      ['actionlint', 'runner-label', 'lint', 'medium', '.github/workflows/ci.yml', 4, 4],
      ['actionlint', 'expression', 'lint', 'medium', '.github/workflows/ci.yml', 6, 6],
    ]);
    assert.deepEqual(await rows(second), [['actionlint', 'expression', 'lint', 'medium', '.github/workflows/ci.yml', 6, 6]]);
  });
