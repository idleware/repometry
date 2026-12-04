import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { inspect } from '@repometry/cli';
import { sourceFiles } from '@repometry/core';
import type { FindingResult, Operation, PluginManifest, SourceFile } from '@repometry/core';
import { findExecutable } from '@repometry/tool-process';
import type { ProcessRequest, ProcessResult, RunProcess } from '@repometry/tool-process';
import manifest from '../../main/ts/index.js';
import { stylelintPlugin } from '../../main/ts/plugin.js';
import { lintOptions } from '@repometry/tool-process/internal/lint-costs.js';

const encoder = new TextEncoder();
const file = (path: string, text: string): SourceFile => ({ path, bytes: encoder.encode(text) });
const batch = fileURLToPath(new URL('../../main/ts/batch.js', import.meta.url));
const fixture = (name: string) => readFile(new URL('../../../../src/test/fixtures/' + name, import.meta.url), 'utf8');

/** A repository with its Stylelint configuration, and what the batch printed for its stylesheets with Stylelint 15.11.0. */
const repository = JSON.parse(await fixture('stylelint-repository.json')) as Record<string, string>;
const stylesheets = Object.entries(repository).filter(([path]) => path.endsWith('.css')).map(([path, text]) => file(path, text));
const recorded = await fixture('stylelint-batch-output.json');

async function folder(t: TestContext, prefix = 'repometry-stylelint-'): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

/** An installed Stylelint package as npm lays it out: node_modules/.bin/stylelint links to the package's script. */
async function stylelintPackage(root: string, version: string | undefined, index = 'module.exports = {};\n', link = true, main = 'index.js') {
  const directory = join(root, 'node_modules', 'stylelint');
  await mkdir(join(directory, 'bin'), { recursive: true });
  await mkdir(join(root, 'node_modules', '.bin'), { recursive: true });
  await writeFile(join(directory, 'package.json'), JSON.stringify({ name: 'stylelint', version, main }));
  await writeFile(join(directory, main), index);
  await writeFile(join(directory, 'bin', 'stylelint.mjs'), '');
  const executable = join(root, 'node_modules', '.bin', 'stylelint');
  if (link) await symlink('../stylelint/bin/stylelint.mjs', executable);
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

test('the manifest needs stylelint on PATH and a local repository, and claims CSS, SCSS, Sass and Less files', () => {
  assert.equal(manifest.id, 'stylelint');
  assert.equal(manifest.category, 'maintainability');
  assert.deepEqual(manifest.requires, { tools: ['stylelint'], localRepository: true });
  assert.deepEqual(manifest.include, ['**/*.{css,scss,sass,less}']);
  assert.equal(manifest.optionsSchema, lintOptions);
});

test('one Node.js process lints the snapshot texts with the Stylelint on PATH, and a recorded result maps rules, levels and ranges', async t => {
  const root = await folder(t);
  const { directory, executable } = await stylelintPackage(root, '15.11.0');
  const { run, calls } = runner(() => ok(recorded));
  const { created, execute, diagnostics } = await lintWith(stylelintPlugin(run, async () => executable), root, stylesheets);
  assert.deepEqual((created as { tools?: object }).tools, { stylelint: '15.11.0' });
  const { findings, measurements } = await execute();
  assert.deepEqual(measurements, []);
  assert.deepEqual(findings, [
    { check: 'color-no-invalid-hex', level: 'high', message: 'Unexpected invalid hex color "#ffz"', path: 'src/a.css', line: 2, endLine: 2 },
    { check: 'length-zero-no-unit', level: 'medium', message: 'Unexpected unit', path: 'src/a.css', line: 3, endLine: 3 },
    { check: 'declaration-block-no-duplicate-properties', level: 'high', message: 'Unexpected duplicate "color"', path: 'src/a.css', line: 4, endLine: 4 },
    { check: 'block-no-empty', level: 'medium', message: 'Unexpected empty block', path: 'src/a.css', line: 7, endLine: 9 },
    { check: 'CssSyntaxError', level: 'high', message: 'Unclosed block', path: 'src/broken.css', line: 2, endLine: 2 },
  ]);
  assert.deepEqual(diagnostics, [['stylelint reported an invalid option: Invalid option value "tiny" for rule "color-hex-length"', undefined]]);
  assert.equal(calls.length, 1);
  const [{ command, args, request }] = calls as [Call];
  assert.equal(command, process.execPath);
  assert.deepEqual(args, [batch, directory]);
  assert.equal(request.cwd, root);
  assert.deepEqual(JSON.parse(request.input!), stylesheets.map(({ path, bytes }) => ({ path, text: new TextDecoder().decode(bytes) })));
  assert.equal(request.timeoutMs, 300_000);
  assert.equal(request.maxOutputBytes, 64 * 1024 * 1024);
});

test('other severities are unknown, files that fail give a diagnostic, and files Repometry did not give are dropped', async t => {
  const root = await folder(t);
  const { executable } = await stylelintPackage(root, '16.0.0');
  const { run } = runner(() => ok([
    { path: 'a.css', warnings: [
      { rule: 'plugin/rule', severity: 'off', text: 'Plugin text (plugin/rule)', line: 6, column: 1, endLine: 3 },
      { severity: 'warning', text: 'A warning without a rule', line: 5 },
      { rule: 'only-suffix', severity: 'error', text: ' (only-suffix)', line: 4 },
      { rule: 'no-position', severity: 'error', text: 'Somewhere (no-position) in the file' },
      { rule: 'zero', severity: 'warning', text: 'Line zero', line: 0 },
      { rule: 'no-text', severity: 'error', text: '', line: 1 },
      'not a warning',
    ], invalidOptions: ['Invalid option "x"', ''] },
    { path: 'b.scss', error: `No configuration provided for ${root}/b.scss` },
    { path: 'c.less', warnings: [], invalidOptions: ['Invalid option "x"'] },
    { path: 'vendor/skip.css', warnings: [{ rule: 'x', severity: 'error', text: 'Excluded', line: 1 }] },
    { warnings: [] },
  ]));
  const { execute, diagnostics } = await lintWith(stylelintPlugin(run, async () => executable), root, [file('a.css', ''), file('b.scss', ''), file('c.less', '')]);
  assert.deepEqual((await execute()).findings, [
    { check: 'no-position', level: 'high', message: 'Somewhere (no-position) in the file', path: 'a.css' },
    { check: 'zero', level: 'medium', message: 'Line zero', path: 'a.css' },
    { check: 'only-suffix', level: 'high', message: ' (only-suffix)', path: 'a.css', line: 4, endLine: 4 },
    { check: '(unclassified)', level: 'medium', message: 'A warning without a rule', path: 'a.css', line: 5, endLine: 5 },
    { check: 'plugin/rule', level: 'unknown', message: 'Plugin text', path: 'a.css', line: 6, endLine: 6 },
  ]);
  assert.deepEqual(diagnostics, [['stylelint reported an invalid option: Invalid option "x"', undefined],
    ['stylelint could not lint the file: No configuration provided for b.scss', 'b.scss']]);
});

test('a snapshot without stylesheets does not start Stylelint', async t => {
  const root = await folder(t);
  const { executable } = await stylelintPackage(root, '16.0.0');
  const { run, calls } = runner(() => assert.fail('stylelint should not run'));
  assert.deepEqual(await (await lintWith(stylelintPlugin(run, async () => executable), root, [])).execute(), { measurements: [], findings: [] });
  assert.equal(calls.length, 0);
});

test('a Windows command shim finds the Stylelint package beside node_modules/.bin', async t => {
  const root = await folder(t);
  const { executable } = await stylelintPackage(root, '16.2.0', undefined, false);
  const { execute, created } = await lintWith(stylelintPlugin(runner(() => ok([])).run, async () => executable), root, [file('a.css', '')]);
  assert.deepEqual((created as { tools?: object }).tools, { stylelint: '16.2.0' });
  assert.deepEqual(await execute(), { measurements: [], findings: [] });
});

test('a stylelint that is missing, outside a package or without a version fails the lint without running it', async t => {
  const root = await folder(t);
  const versionless = await stylelintPackage(join(root, 'versionless'), undefined);
  const loose = join(root, 'stylelint');
  await writeFile(loose, '');
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'project' }));
  for (const [executable, reason] of [[undefined, 'stylelint is not on PATH'], [versionless.executable, 'the Stylelint package on PATH has no version'],
    [loose, 'the stylelint executable on PATH is not part of a Stylelint package'],
    [join(root, 'missing'), 'the stylelint executable on PATH is not part of a Stylelint package']] as const) {
    const { run, calls } = runner(() => assert.fail('stylelint should not run'));
    const { created, execute } = await lintWith(stylelintPlugin(run, async () => executable), root, [file('a.css', '')]);
    assert.equal((created as { tools?: object }).tools, undefined);
    await assert.rejects(execute(), { message: reason });
    assert.equal(calls.length, 0);
  }
});

test('failures of the Stylelint process name the reason, with paths relative to the repository', async t => {
  const root = await folder(t);
  const { executable } = await stylelintPackage(root, '16.0.0');
  const cases: [ProcessResult | Error, string][] = [
    [ok({ error: `Cannot find module 'stylelint-scss' from ${root}/.stylelintrc.json` }), "stylelint could not load: Cannot find module 'stylelint-scss' from .stylelintrc.json"],
    [ok(''), 'stylelint printed output that is not a JSON report'],
    [ok('[{"path": '), 'stylelint printed output that is not a JSON report'],
    [ok({ results: [] }), 'stylelint printed a JSON report that is not a list of files'],
    [{ exitCode: 1, stdout: '', stderr: `node:internal/modules\n${root}/x\n` }, 'stylelint exited with code 1: node:internal/modules'],
    [ok('', 134), 'stylelint exited with code 134 without output'],
    [new Error('timed out after 300 s'), 'stylelint timed out after 300 s'],
    [new Error('printed more than 64 MiB'), 'stylelint printed more than 64 MiB'],
  ];
  for (const [result, reason] of cases) {
    const { run } = runner(() => {
      if (result instanceof Error) throw result;
      return result;
    });
    await assert.rejects((await lintWith(stylelintPlugin(run, async () => executable), root, [file('a.css', '')])).execute(), { message: reason });
  }
});

test('the batch lints each text with its file name from the repository root, keeps stdout for the results and reports files that fail', async t => {
  const root = await folder(t);
  const { executable } = await stylelintPackage(root, '15.11.0', `
    const { relative } = require('node:path');
    module.exports = Object.assign(() => {}, { lint: async ({ code, codeFilename, cwd, files }) => {
      console.log('a plugin prints');
      if (files !== undefined || cwd !== process.cwd()) throw new Error('code and cwd only');
      const path = relative(cwd, codeFilename);
      if (path.startsWith('ignored')) return { results: [] };
      if (code.includes('crash')) throw new Error('No configuration provided for ' + codeFilename + '\\nstack');
      return { results: [{
        warnings: [{ rule: 'color-no-invalid-hex', severity: 'error', text: 'Bad hex in ' + path + ' (color-no-invalid-hex)', line: 2, column: 3, endLine: 2, endColumn: 7 },
          { rule: 'plugin/no-severity', text: 'A plugin warning (plugin/no-severity)', line: 1, column: 1 }],
        parseErrors: [{ stylelintType: 'parseError', text: 'Unknown word', line: 3, column: 1 }],
        invalidOptionWarnings: [{ text: 'Invalid option value "tiny" for rule "color-hex-length"' }],
        deprecations: [{ text: 'Deprecated' }],
      }] };
    } });
  `);
  const plugin = stylelintPlugin(undefined, async () => executable);
  const { execute, diagnostics } = await lintWith(plugin, root, [file('src/a.css', 'a {}'), file('src/b.css', 'crash'), file('ignored/c.css', '')]);
  assert.deepEqual((await execute()).findings, [
    { check: 'plugin/no-severity', level: 'high', message: 'A plugin warning', path: 'src/a.css', line: 1, endLine: 1 },
    { check: 'color-no-invalid-hex', level: 'high', message: 'Bad hex in src/a.css', path: 'src/a.css', line: 2, endLine: 2 },
    { check: 'parseError', level: 'high', message: 'Unknown word', path: 'src/a.css', line: 3, endLine: 3 },
  ]);
  assert.deepEqual(diagnostics, [['stylelint reported an invalid option: Invalid option value "tiny" for rule "color-hex-length"', undefined],
    ['stylelint could not lint the file: No configuration provided for src/b.css', 'src/b.css']]);

  const lintless = await stylelintPackage(join(root, 'lintless'), '16.0.0', 'export default {};\n', true, 'index.mjs');
  await assert.rejects((await lintWith(stylelintPlugin(undefined, async () => lintless.executable), root, [file('a.css', '')])).execute(),
    { message: 'stylelint could not load: the Stylelint package has no lint function' });
  const broken = await stylelintPackage(join(root, 'broken'), '16.0.0', 'throw new Error("cannot load\\nstack");\n');
  await assert.rejects((await lintWith(stylelintPlugin(undefined, async () => broken.executable), root, [file('a.css', '')])).execute(),
    { message: 'stylelint could not load: cannot load' });
  const esm = await stylelintPackage(join(root, 'esm'), '16.0.0', 'export const lint = async () => ({ results: [{ warnings: [] }] });\n', true, 'index.mjs');
  assert.deepEqual(await (await lintWith(stylelintPlugin(undefined, async () => esm.executable), root, [file('a.css', '')])).execute(), { measurements: [], findings: [] });
});

const stylelint = await findExecutable('stylelint');

test('with stylelint on PATH, each commit is linted from its own contents with the configuration and ignore file on disk',
  { skip: stylelint === undefined && 'stylelint is not on PATH' }, async t => {
    const root = await folder(t);
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, encoding: 'utf8' }).trim();
    git('init', '--quiet');
    for (const [path, text] of Object.entries(repository)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    git('add', '--all');
    git('commit', '--quiet', '-m', 'first');
    const first = git('rev-parse', 'HEAD');
    await writeFile(join(root, 'src/a.css'), 'a {\n  color: #fff;\n  margin: 0px;\n}\n');
    await rm(join(root, 'src/broken.css'));
    git('add', '--all');
    git('commit', '--quiet', '-m', 'second');
    const second = git('rev-parse', 'HEAD');
    // The working tree differs from both commits; only the inspected snapshot counts.
    await writeFile(join(root, 'src/a.css'), 'a {}\n');
    const output = join(root, '.repometry');
    const rows = async (revision: string) => {
      const inspected = await inspect({ directory: root, output, source: { revision }, plugins: [manifest] });
      const plugin = (inspected.appliedConfig.plugins as { id: string; tools: Record<string, string> }[]).find(({ id }) => id === 'stylelint');
      assert.match(plugin?.tools.stylelint ?? '', /^\d+\.\d+\.\d+/);
      return { diagnostics: inspected.diagnostics.map(({ message }) => message),
        findings: inspected.findings?.filter(({ tool }) => tool === 'stylelint').map(({ rule, category, level, path, line, endLine }) => [rule, category, level, path, line, endLine]) };
    };
    const invalid = ['stylelint reported an invalid option: Invalid option value "tiny" for rule "color-hex-length"'];
    assert.deepEqual(await rows(first), { diagnostics: invalid, findings: [
      ['color-no-invalid-hex', 'lint', 'high', 'src/a.css', 2, 2],
      ['length-zero-no-unit', 'lint', 'medium', 'src/a.css', 3, 3],
      ['declaration-block-no-duplicate-properties', 'lint', 'high', 'src/a.css', 4, 4],
      ['block-no-empty', 'lint', 'medium', 'src/a.css', 7, 9],
      ['CssSyntaxError', 'lint', 'high', 'src/broken.css', 2, 2],
    ] });
    assert.deepEqual(await rows(second), { diagnostics: invalid, findings: [['length-zero-no-unit', 'lint', 'medium', 'src/a.css', 3, 3]] });
  });
