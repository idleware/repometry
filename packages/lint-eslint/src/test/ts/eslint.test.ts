import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { inspect } from '@repometry/cli';
import { sourceFiles } from '@repometry/core';
import type { FindingResult, Operation, PluginManifest, SourceFile } from '@repometry/core';
import manifest from '../../main/ts/index.js';
import { eslintPlugin } from '../../main/ts/plugin.js';
import { findExecutable } from '@repometry/tool-process';
import type { ProcessRequest, ProcessResult, RunProcess } from '@repometry/tool-process';
import { lintOptions } from '@repometry/tool-process/internal/lint-costs.js';

const encoder = new TextEncoder();
const file = (path: string, text: string): SourceFile => ({ path, bytes: encoder.encode(text) });
const batch = fileURLToPath(new URL('../../main/ts/batch.js', import.meta.url));

async function folder(t: TestContext, prefix = 'repometry-eslint-'): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

/** An installed ESLint package as npm lays it out: node_modules/.bin/eslint links to the package's script. */
async function eslintPackage(root: string, version: string, index = 'module.exports = {};\n', link = true) {
  const directory = join(root, 'node_modules', 'eslint');
  await mkdir(join(directory, 'bin'), { recursive: true });
  await mkdir(join(root, 'node_modules', '.bin'), { recursive: true });
  await writeFile(join(directory, 'package.json'), JSON.stringify({ name: 'eslint', version, main: 'index.js' }));
  await writeFile(join(directory, 'index.js'), index);
  await writeFile(join(directory, 'bin', 'eslint.js'), '');
  const executable = join(root, 'node_modules', '.bin', 'eslint');
  if (link) await symlink('../eslint/bin/eslint.js', executable);
  else await writeFile(executable, '');
  return { directory, executable };
}

type Call = { command: string; args: readonly string[]; request: ProcessRequest };

function runner(answer: (call: Call) => ProcessResult | Promise<ProcessResult>) {
  const calls: Call[] = [];
  const run: RunProcess = async (command, args, request) => {
    const call = { command, args, request };
    calls.push(call);
    return answer(call);
  };
  return { run, calls };
}

async function lintWith(plugin: PluginManifest, root: string, files: readonly SourceFile[]) {
  const created = await plugin.create(undefined, { root, matchesPath: () => true });
  const [operation] = created.operations as readonly Operation[];
  const diagnostics: [string, string | undefined][] = [];
  const execute = () => Promise.resolve(operation!.execute({
    read: <T>(port: string, contract: { id: string }) => {
      assert.equal(port, 'files');
      assert.equal(contract.id, sourceFiles.id);
      return files as T;
    },
    emitDiagnostic: (message, path) => diagnostics.push([message, path]),
  })) as Promise<FindingResult>;
  return { created, execute, diagnostics };
}

const ok = (stdout: unknown, exitCode = 0): ProcessResult => ({ exitCode, stdout: typeof stdout === 'string' ? stdout : JSON.stringify(stdout), stderr: '' });

test('the manifest needs eslint on PATH and a local repository, and claims JavaScript and TypeScript files', () => {
  assert.equal(manifest.id, 'eslint');
  assert.equal(manifest.category, 'maintainability');
  assert.deepEqual(manifest.requires, { tools: ['eslint'], localRepository: true });
  assert.ok(manifest.include?.[0]?.includes('tsx'));
  assert.equal(manifest.optionsSchema, lintOptions);
});

test('one Node.js process lints the snapshot texts with the ESLint on PATH, mapped as an imported ESLint report', async t => {
  const root = await folder(t);
  const { directory, executable } = await eslintPackage(root, '9.6.0');
  const { run, calls } = runner(() => ok([
    { path: 'src/a.js', messages: [
      { ruleId: 'no-debugger', severity: 2, message: 'Unexpected debugger', line: 2, endLine: 2, fatal: null },
      { ruleId: 'no-multi-str', severity: 1, message: 'Multiline string', line: 4, endLine: 5, fix: { range: [0, 1], text: '' } },
      { ruleId: 'plugin/rule', severity: 0, message: 'Off but printed', line: 6, endLine: 3, suggestions: [] },
      { ruleId: null, severity: 1, message: 'Unused eslint-disable directive', line: 0 },
      { severity: 2, message: '' },
    ] },
    { path: 'src/bad.js', messages: [{ ruleId: null, fatal: true, severity: 2, message: 'Parsing error: Unexpected token', line: 1 }] },
    { path: 'src/broken.js', error: `Error while loading rule 'x' from ${root}/rules/x.js` },
    { path: 'vendor/skip.js', messages: [{ ruleId: 'no-debugger', severity: 2, message: 'Excluded', line: 1 }] },
  ]));
  const files = [file('src/a.js', 'const a = 1;\ndebugger;\n'), file('src/bad.js', 'let = ;\n'), file('src/broken.js', '')];
  const { created, execute, diagnostics } = await lintWith(eslintPlugin(run, async () => executable), root, files);
  assert.deepEqual((created as { tools?: object }).tools, { eslint: '9.6.0' });
  const { findings } = await execute();
  assert.deepEqual(findings, [
    { check: 'no-debugger', level: 'high', message: 'Unexpected debugger', path: 'src/a.js', line: 2, endLine: 2 },
    { check: 'no-multi-str', level: 'medium', message: 'Multiline string', path: 'src/a.js', line: 4, endLine: 5 },
    { check: 'plugin/rule', level: 'unknown', message: 'Off but printed', path: 'src/a.js', line: 6, endLine: 6 },
    { check: '(unclassified)', level: 'medium', message: 'Unused eslint-disable directive', path: 'src/a.js' },
    { check: 'parse-error', level: 'high', message: 'Parsing error: Unexpected token', path: 'src/bad.js', line: 1, endLine: 1 },
  ]);
  assert.deepEqual(diagnostics, [["eslint could not lint the file: Error while loading rule 'x' from rules/x.js", 'src/broken.js']]);
  assert.equal(calls.length, 1);
  const [{ command, args, request }] = calls as [Call];
  assert.equal(command, process.execPath);
  assert.deepEqual(args, [batch, directory]);
  assert.equal(request.cwd, root);
  assert.deepEqual(JSON.parse(request.input!), files.map(({ path, bytes }) => ({ path, text: new TextDecoder().decode(bytes) })));
  assert.equal(request.timeoutMs, 300_000);
  assert.equal(request.maxOutputBytes, 64 * 1024 * 1024);
});

test('a Windows command shim finds the ESLint package beside node_modules/.bin', async t => {
  const root = await folder(t);
  const { executable } = await eslintPackage(root, '8.57.0', undefined, false);
  const { execute, created } = await lintWith(eslintPlugin(runner(() => ok([])).run, async () => executable), root, [file('a.js', '')]);
  assert.deepEqual((created as { tools?: object }).tools, { eslint: '8.57.0' });
  assert.deepEqual(await execute(), { measurements: [], findings: [] });
});

test('an eslint that is missing, outside a package or older than 8.57 fails the lint without running it', async t => {
  const root = await folder(t);
  const old = await eslintPackage(join(root, 'old'), '8.56.0');
  const loose = join(root, 'eslint');
  await writeFile(loose, '');
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'project' }));
  const dangling = join(root, 'dangling');
  await symlink(join(root, 'missing.js'), dangling);
  for (const [executable, reason] of [[undefined, 'eslint is not on PATH'], [old.executable, 'ESLint 8.57.0 or later is required, found 8.56.0'],
    [loose, 'the eslint executable on PATH is not part of an ESLint package'],
    [dangling, 'the eslint executable on PATH is not part of an ESLint package']] as const) {
    const { run, calls } = runner(() => assert.fail('eslint should not run'));
    const { created, execute } = await lintWith(eslintPlugin(run, async () => executable), root, [file('a.js', '')]);
    assert.equal((created as { tools?: object }).tools, undefined);
    await assert.rejects(execute(), { message: reason });
    assert.equal(calls.length, 0);
  }
});

test('failures of the ESLint process name the reason, with paths relative to the repository', async t => {
  const root = await folder(t);
  const { executable } = await eslintPackage(root, '10.0.0');
  const cases: [ProcessResult | Error, string][] = [
    [ok({ error: `Cannot find package 'plugin' imported from ${root}/eslint.config.js` }), "eslint could not load: Cannot find package 'plugin' imported from eslint.config.js"],
    [ok(''), 'eslint printed output that is not a JSON report'],
    [ok('[{"path": '), 'eslint printed output that is not a JSON report'],
    [ok({ results: [] }), 'eslint printed a JSON report that is not a list of files'],
    [{ exitCode: 1, stdout: '', stderr: `node:internal/modules\n${root}/x\n` }, 'eslint exited with code 1: node:internal/modules'],
    [ok('', 134), 'eslint exited with code 134 without output'],
    [new Error('timed out after 300 s'), 'eslint timed out after 300 s'],
    [new Error('printed more than 64 MiB'), 'eslint printed more than 64 MiB'],
  ];
  for (const [result, reason] of cases) {
    const { run } = runner(() => {
      if (result instanceof Error) throw result;
      return result;
    });
    await assert.rejects((await lintWith(eslintPlugin(run, async () => executable), root, [file('a.js', '')])).execute(), { message: reason });
  }
});

test('the batch loads ESLint once, keeps its stdout for the results, and reports files and configurations that fail', async t => {
  const root = await folder(t);
  const { executable } = await eslintPackage(root, '9.0.0', `
    const { existsSync } = require('node:fs');
    const { join } = require('node:path');
    class ESLint {
      constructor({ cwd }) { this.cwd = cwd; }
      async calculateConfigForFile() {
        if (existsSync(join(this.cwd, 'broken-config'))) throw new Error('Config is broken\\nat line 1');
        return {};
      }
      async lintText(text, { filePath, warnIgnored }) {
        console.log('a rule prints');
        if (text.includes('crash')) throw new Error('Rule crashed\\nstack');
        if (warnIgnored !== false) throw new Error('warnIgnored must be false');
        return text.split('\\n').flatMap((line, index) => line.includes('debugger')
          ? [{ filePath, messages: [{ ruleId: 'no-debugger', severity: 2, message: 'Unexpected debugger', line: index + 1, column: 1, endLine: index + 1, fix: {} }] }]
          : []);
      }
    }
    module.exports = { loadESLint: async ({ cwd }) => { if (cwd !== process.cwd()) throw new Error('cwd'); return ESLint; } };
  `);
  const plugin = eslintPlugin(undefined, async () => executable);
  const { execute, diagnostics } = await lintWith(plugin, root, [file('src/a.js', 'ok\ndebugger;\n'), file('src/b.js', 'crash')]);
  assert.deepEqual((await execute()).findings, [{ check: 'no-debugger', level: 'high', message: 'Unexpected debugger', path: 'src/a.js', line: 2, endLine: 2 }]);
  assert.deepEqual(diagnostics, [['eslint could not lint the file: Rule crashed', 'src/b.js']]);
  await writeFile(join(root, 'broken-config'), '');
  await assert.rejects((await lintWith(plugin, root, [file('src/a.js', '')])).execute(), { message: 'eslint could not load: Config is broken' });

  const ancient = await eslintPackage(join(root, 'ancient'), '8.57.0', 'module.exports = { ESLint: class {} };');
  await assert.rejects((await lintWith(eslintPlugin(undefined, async () => ancient.executable), root, [file('a.js', '')])).execute(),
    { message: 'eslint could not load: ESLint 8.57.0 or later is required' });
});

test('an ESLint report imported with --import eslint= and the plugin give the same findings', async t => {
  const root = await folder(t);
  const { executable } = await eslintPackage(join(root, '.tools'), '9.6.0');
  await mkdir(join(root, 'src'));
  await mkdir(join(root, 'vendor'));
  for (const path of ['src/a.js', 'src/b.ts', 'vendor/skip.js']) await writeFile(join(root, path), 'export const value = 1;\n');
  const results = [
    { path: 'src/a.js', messages: [
      { ruleId: 'no-debugger', severity: 2, message: 'Unexpected debugger statement.', line: 1, column: 1, endLine: 1, endColumn: 10 },
      { ruleId: 'no-multi-str', severity: 1, message: 'Multiline support is limited.', line: 2, column: 11, endLine: 4, endColumn: 2,
        fix: { range: [10, 20], text: '' } },
      { ruleId: null, severity: 1, message: 'Unused eslint-disable directive (no problems were reported).', line: 5, column: 1 },
    ] },
    { path: 'src/b.ts', messages: [{ ruleId: null, fatal: true, severity: 2, message: 'Parsing error: Unexpected token', line: 3, column: 7 }] },
    { path: 'vendor/skip.js', messages: [{ ruleId: 'no-debugger', severity: 2, message: 'Excluded', line: 1 }] },
  ];
  const report = join(root, '.tools', 'eslint.json');
  await writeFile(report, JSON.stringify(results.map(({ path, messages }) => ({ filePath: join(root, path), messages, errorCount: 1, warningCount: 1,
    fixableErrorCount: 0, fixableWarningCount: 1, suppressedMessages: [] }))));
  const output = join(root, '.repometry');
  const request = { directory: root, output, source: { workingTree: true }, exclude: ['vendor', '.tools'] } as const;
  const imported = await inspect({ ...request, findingInputs: [{ format: 'eslint', category: 'lint', file: report }] });
  const { requires: _requires, ...local } = eslintPlugin(runner(() => ok(results)).run, async () => executable);
  const linted = await inspect({ ...request, plugins: [local as PluginManifest] });
  assert.equal(imported.findings?.length, 4);
  // As saved: an imported finding carries an empty `related` key that JSON drops.
  const saved = (findings: unknown) => JSON.parse(JSON.stringify(findings)) as unknown;
  assert.deepEqual(saved(linted.findings), saved(imported.findings));
});

const eslint = await findExecutable('eslint');

test('with eslint on PATH, each commit is linted from its own contents with the configuration on disk',
  { skip: eslint === undefined && 'eslint is not on PATH' }, async t => {
    const root = await folder(t);
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, encoding: 'utf8' }).trim();
    git('init', '--quiet');
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'fixture', type: 'module' }));
    await writeFile(join(root, 'eslint.config.js'), 'export default [{ rules: { "no-debugger": "error", eqeqeq: "warn", "no-multi-str": "error" } }];\n');
    await mkdir(join(root, 'src'));
    const commit = async (text: string) => {
      await writeFile(join(root, 'src/a.js'), text);
      git('add', '--all');
      git('commit', '--quiet', '-m', 'change');
      return git('rev-parse', 'HEAD');
    };
    const first = await commit('debugger;\nlet = ;\n');
    const second = await commit('export const same = (a, b) => a == b;\nexport const text = "a\\\nb";\n');
    await writeFile(join(root, 'src/a.js'), 'debugger;\n');
    const output = join(root, '.repometry');
    const rows = async (revision: string) => {
      const inspected = await inspect({ directory: root, output, source: { revision }, plugins: [manifest] });
      assert.deepEqual(inspected.diagnostics, []);
      const plugin = (inspected.appliedConfig.plugins as { id: string; tools: Record<string, string> }[]).find(({ id }) => id === 'eslint');
      assert.match(plugin?.tools.eslint ?? '', /^\d+\.\d+\.\d+/);
      return inspected.findings?.filter(({ tool }) => tool === 'eslint').map(({ tool, rule, level, path, line, endLine }) => [tool, rule, level, path, line, endLine]);
    };
    assert.deepEqual(await rows(first), [['eslint', 'parse-error', 'high', 'src/a.js', 2, 2]]);
    assert.deepEqual(await rows(second), [['eslint', 'eqeqeq', 'medium', 'src/a.js', 1, 1], ['eslint', 'no-multi-str', 'high', 'src/a.js', 2, 3]]);
  });
