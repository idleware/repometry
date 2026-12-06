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
import { zizmorPlugin } from '../../main/ts/plugin.js';
import manifest from '../../main/ts/index.js';

const encoder = new TextEncoder();
const file = (path: string, text: string): SourceFile => ({ path, bytes: encoder.encode(text) });
const fixture = (name: string) => readFile(new URL('../../../../src/test/fixtures/' + name, import.meta.url), 'utf8');

/** A snapshot and the report `zizmor --offline --no-exit-codes --quiet --format json .` 1.32.0 printed for it. */
const snapshot = Object.entries(JSON.parse(await fixture('zizmor-snapshot.json')) as Record<string, string>).map(([path, text]) => file(path, text));
const recorded = await fixture('zizmor-json-report.json');
const args = ['--offline', '--no-exit-codes', '--quiet', '--format', 'json', '.'];

type Call = { command: string; args: readonly string[]; request: ProcessRequest; tree?: Record<string, string> };

/** A runner that answers `--version` and then audits with the given result, recording each call and the folder it audited. */
function runner(audit: (directory: string, call: Call) => ProcessResult | Promise<ProcessResult>, version: ProcessResult | Error = ok('zizmor 1.32.0\n')) {
  const calls: Call[] = [];
  const run: RunProcess = async (command, args, request) => {
    const call: Call = { command, args, request };
    calls.push(call);
    if (args[0] === '--version') {
      if (version instanceof Error) throw version;
      return version;
    }
    call.tree = await tree(request.cwd);
    return audit(request.cwd, call);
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

const locate = async () => '/opt/homebrew/bin/zizmor';

async function auditWith(run: RunProcess, files: readonly SourceFile[], root = tmpdir()) {
  const plugin = zizmorPlugin(run, locate);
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

const finding = (path: string, ident: string, severity: string, desc: string, row = 0, endRow = row, extra: Record<string, unknown> = {}) => ({
  ident, desc, determinations: { confidence: 'High', severity, persona: 'Regular' }, ignored: false, fixes: [],
  locations: [{
    symbolic: { key: { Local: { verbatim_path: path } }, annotation: 'why', route: { route: [] }, feature_kind: 'Normal', kind: 'Primary' },
    concrete: { location: { start_point: { row, column: 0 }, end_point: { row: endRow, column: 1 } }, feature: '', comments: [] },
  }],
  ...extra,
});

test('the manifest is opt-in security metadata: it needs zizmor on PATH, has no options and claims workflows, actions, Dependabot and zizmor configs', () => {
  assert.equal(manifest.id, 'zizmor');
  assert.equal(manifest.category, 'security');
  assert.deepEqual(manifest.requires, { tools: ['zizmor'] });
  assert.deepEqual(manifest.include,
    ['.github/workflows/*.{yml,yaml}', '**/action.{yml,yaml}', '.github/dependabot.{yml,yaml}', 'zizmor.{yml,yaml}', '.github/zizmor.{yml,yaml}']);
  assert.equal(manifest.optionsSchema, undefined);
});

test('zizmor audits a copy of the snapshot with its config offline, and a recorded report maps idents, severities and primary locations', async () => {
  let audited = '';
  const { run, calls } = runner(directory => {
    audited = directory;
    return ok(recorded);
  });
  const { created, execute } = await auditWith(run, snapshot);
  assert.deepEqual((created as { tools?: object }).tools, { zizmor: '1.32.0' });
  const { findings, measurements } = await execute();
  assert.deepEqual(measurements, []);
  const pinned = 'unpinned action reference: action is not pinned to a hash (required by blanket policy)';
  const injection = 'code injection via template expansion: may expand into attacker-controllable code';
  assert.deepEqual(findings, [
    { check: 'dependabot-cooldown', level: 'medium', message: 'insufficient cooldown in Dependabot updates: insufficient implicit default-days (less than 7)',
      path: '.github/dependabot.yml', line: 3, endLine: 3 },
    { check: 'dangerous-triggers', level: 'high', message: 'use of fundamentally insecure workflow trigger: pull_request_target is almost always used insecurely',
      path: '.github/workflows/ci.yml', line: 4, endLine: 4 },
    { check: 'excessive-permissions', level: 'medium', message: 'overly broad permissions: default permissions used due to no permissions: block',
      path: '.github/workflows/ci.yml', line: 6, endLine: 12 },
    { check: 'unpinned-uses', level: 'high', message: pinned, path: '.github/workflows/ci.yml', line: 9, endLine: 9 },
    { check: 'unpinned-uses', level: 'high', message: pinned, path: '.github/workflows/ci.yml', line: 10, endLine: 10 },
    { check: 'template-injection', level: 'high', message: injection, path: '.github/workflows/ci.yml', line: 11, endLine: 11 },
    { check: 'template-injection', level: 'high', message: injection, path: 'actions/setup/action.yml', line: 6, endLine: 6 },
    { check: 'unpinned-uses', level: 'high', message: pinned, path: 'actions/setup/action.yml', line: 8, endLine: 8 },
  ]);
  assert.equal(calls.length, 2);
  const audit = calls[1]!;
  assert.equal(audit.command, '/opt/homebrew/bin/zizmor');
  assert.deepEqual(audit.args, args);
  assert.deepEqual(audit.tree, Object.fromEntries(snapshot.map(({ path, bytes }) => [path, new TextDecoder().decode(bytes)])));
  assert.equal(audit.request.cwd, audited);
  assert.equal(audit.request.timeoutMs, 300_000);
  assert.equal(audit.request.maxOutputBytes, 64 * 1024 * 1024);
  await assert.rejects(stat(audited), { code: 'ENOENT' });
});

test('severities outside High, Medium, Low and Informational are unknown, and findings without a usable primary location are dropped', async () => {
  const { run } = runner(directory => ok(JSON.stringify([
    finding('./a/action.yml', 'made-up', 'Unknown', 'A severity zizmor reports when unsure'),
    finding('a/action.yml', 'low', 'Low', 'Low', 1),
    finding(join(directory, 'a/action.yml'), 'informational', 'Informational', 'Absolute inside the folder', 2),
    finding('a/action.yml', 'no-annotation', 'Medium', 'Without annotation', 3, 1, { locations: [{
      symbolic: { key: { Local: { verbatim_path: 'a/action.yml' } }, kind: 'Primary' },
      concrete: { location: { start_point: { row: 3, column: 0 }, end_point: { row: 1, column: 0 } } } }] }),
    finding('a/action.yml', 'ignored', 'High', 'Ignored by a comment', 0, 0, { ignored: true }),
    finding('vendor/action.yml', 'unlisted', 'High', 'A file Repometry did not give'),
    finding('/elsewhere/action.yml', 'outside', 'High', 'Outside the folder'),
    finding('zizmor.yml', 'config', 'High', 'The configuration file'),
    finding('a/action.yml', 'related-only', 'High', 'No primary location', 0, 0, { locations: [{
      symbolic: { key: { Local: { verbatim_path: 'a/action.yml' } }, kind: 'Related' },
      concrete: { location: { start_point: { row: 0, column: 0 }, end_point: { row: 0, column: 0 } } } }] }),
    finding('a/action.yml', 'no-row', 'High', 'No row', 0, 0, { locations: [{
      symbolic: { key: { Local: { verbatim_path: 'a/action.yml' } }, kind: 'Primary' }, concrete: { location: { start_point: { row: -1 } } } }] }),
    finding('a/action.yml', 'remote', 'High', 'A remote input', 0, 0, { locations: [{
      symbolic: { key: { Remote: { slug: 'o/r' } }, kind: 'Primary' }, concrete: { location: { start_point: { row: 0 } } } }] }),
    { ...finding('a/action.yml', '', 'High', 'No ident') },
    { ...finding('a/action.yml', 'no-desc', 'High', '') },
    'not a finding',
  ])));
  const { execute } = await auditWith(run, [file('a/action.yml', 'name: a\n'), file('zizmor.yml', 'rules: {}\n')]);
  assert.deepEqual((await execute()).findings, [
    { check: 'made-up', level: 'unknown', message: 'A severity zizmor reports when unsure: why', path: 'a/action.yml', line: 1, endLine: 1 },
    { check: 'low', level: 'low', message: 'Low: why', path: 'a/action.yml', line: 2, endLine: 2 },
    { check: 'informational', level: 'low', message: 'Absolute inside the folder: why', path: 'a/action.yml', line: 3, endLine: 3 },
    { check: 'no-annotation', level: 'medium', message: 'Without annotation', path: 'a/action.yml', line: 4, endLine: 4 },
  ]);
});

test('a message naming the snapshot copy names the repository path instead', async () => {
  const { run } = runner(directory => ok(JSON.stringify([finding('action.yml', 'x', 'Low', `Read ${join(directory, 'action.yml')}`)])));
  const { execute } = await auditWith(run, [file('action.yml', 'name: a\n')]);
  assert.deepEqual((await execute()).findings.map(({ message }) => message), ['Read action.yml: why']);
});

test('a snapshot with only zizmor configs, or no files, does not run zizmor', async () => {
  const idle = runner(() => assert.fail('zizmor should not audit'));
  assert.deepEqual(await (await auditWith(idle.run, [file('zizmor.yml', 'rules: {}\n'), file('.github/zizmor.yaml', 'rules: {}\n')])).execute(),
    { measurements: [], findings: [] });
  assert.deepEqual(await (await auditWith(idle.run, [])).execute(), { measurements: [], findings: [] });
  assert.equal(idle.calls.length, 2);
});

test('empty or malformed output fails the operation with the reason', async () => {
  for (const [stdout, reason] of [['', 'zizmor printed output that is not a JSON report'], ['[{"ident": ', 'zizmor printed output that is not a JSON report'],
    ['{}', 'zizmor printed a JSON report that is not a list of findings']]) {
    const { run } = runner(() => ok(stdout!));
    await assert.rejects((await auditWith(run, [file('action.yml', '')])).execute(), { message: reason });
  }
});

test('a failing zizmor names its exit code and first line of output, with paths inside the snapshot copy', async () => {
  // What zizmor 1.32.0 prints for a zizmor.yml with an unknown key.
  const config = runner(() => ({ exitCode: 1, stdout: '', stderr: 'fatal: no audit was performed\nerror: configuration error in .\n' }));
  await assert.rejects((await auditWith(config.run, [file('action.yml', '')])).execute(), { message: 'zizmor exited with code 1: fatal: no audit was performed' });

  // What zizmor 1.32.0 prints when every collected workflow is invalid.
  const invalid = runner(directory => ({ exitCode: 3, stdout: '',
    stderr: ` WARN zizmor::registry::input: failed to validate file://${join(directory, '.github/workflows/a.yml')} as workflow\nfatal: no audit was performed\n` }));
  await assert.rejects((await auditWith(invalid.run, [file('.github/workflows/a.yml', 'on: [\n')])).execute(),
    { message: 'zizmor exited with code 3: WARN zizmor::registry::input: failed to validate file://.github/workflows/a.yml as workflow' });

  const silent = runner(() => ok('', 4));
  await assert.rejects((await auditWith(silent.run, [file('action.yml', '')])).execute(), { message: 'zizmor exited with code 4 without output' });
});

test('a timeout or an output over the limit fails the operation and removes the copy', async () => {
  for (const reason of ['timed out after 300 s', 'printed more than 64 MiB']) {
    let audited = '';
    const { run } = runner(directory => {
      audited = directory;
      throw new Error(reason);
    });
    await assert.rejects((await auditWith(run, [file('action.yml', '')])).execute(), { message: 'zizmor ' + reason });
    await assert.rejects(stat(audited), { code: 'ENOENT' });
  }
});

test('files outside the snapshot folder are not written', async () => {
  const { run, calls } = runner(() => ok('[]'));
  await (await auditWith(run, [file('../action.yml', 'name: a\n'), file('action.yml', 'name: b\n')])).execute();
  assert.deepEqual(calls[1]!.tree, { 'action.yml': 'name: b\n' });
});

test('a failed version check records no tool version and fails the audit without running zizmor', async () => {
  for (const [version, reason] of [[new Error('timed out after 30 s'), 'zizmor --version timed out after 30 s'],
    [{ exitCode: 1, stdout: '', stderr: 'dyld: Library not loaded\n' }, 'zizmor --version exited with code 1: dyld: Library not loaded'],
    [ok('zizmor\n'), 'zizmor --version printed no version']] as const) {
    const { run, calls } = runner(() => assert.fail('zizmor should not audit'), version);
    const { created, execute } = await auditWith(run, [file('action.yml', '')]);
    assert.equal((created as { tools?: object }).tools, undefined);
    await assert.rejects(execute(), { message: reason });
    assert.equal(calls.length, 1);
  }
  const missing = zizmorPlugin(runner(() => ok('')).run, async () => undefined);
  const created = await missing.create(undefined, { root: tmpdir() });
  await assert.rejects(Promise.resolve((created.operations[0] as Operation).execute({ read: <T>() => [] as T })), { message: 'zizmor is not on PATH' });
});

const zizmor = await findExecutable('zizmor');

async function repository(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'repometry-zizmor-'));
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

const workflow = (trigger: string, expression: string) =>
  `on: ${trigger}\npermissions: {}\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo \${{ ${expression} }}\n`;
const action = 'name: v\ndescription: v\nruns:\n  using: composite\n  steps:\n    - run: echo ${{ github.head_ref }}\n      shell: bash\n';

test('with zizmor on PATH, each commit is audited offline from its own workflows and zizmor.yml',
  { skip: zizmor === undefined && 'zizmor is not on PATH' }, async t => {
    const { root, commit } = await repository(t);
    const first = await commit({ '.github/workflows/ci.yml': workflow('issues', 'github.event.issue.title'), 'vendor/action.yml': action });
    const second = await commit({ '.github/workflows/ci.yml': workflow('push', 'github.head_ref'), 'zizmor.yml': 'rules:\n  template-injection:\n    disable: true\n' });
    // The working tree differs from both commits; only the inspected snapshot counts.
    await writeFile(join(root, '.github/workflows/ci.yml'), 'on: [\n');
    await rm(join(root, 'zizmor.yml'));
    const output = join(root, '.repometry');
    const rows = async (revision: string) => {
      const inspected = await inspect({ directory: root, output, source: { revision }, exclude: ['vendor'], plugins: [manifest as PluginManifest] });
      assert.deepEqual(inspected.diagnostics, []);
      const plugin = (inspected.appliedConfig.plugins as { id: string; tools: Record<string, string> }[]).find(({ id }) => id === 'zizmor');
      assert.match(plugin?.tools.zizmor ?? '', /^\d+\.\d+\.\d+/);
      // @repometry/actions-security, when listed, reports on the same workflows.
      return inspected.findings?.filter(({ tool }) => tool === 'zizmor')
        .map(({ tool, rule, category, level, path, line, endLine }) => [tool, rule, category, level, path, line, endLine]);
    };
    assert.deepEqual(await rows(first), [['zizmor', 'template-injection', 'security', 'high', '.github/workflows/ci.yml', 7, 7]]);
    assert.deepEqual(await rows(second), []);
  });
