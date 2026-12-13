import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { Ajv2020 } from 'ajv/dist/2020.js';
import diffCoverageSchema from '@repometry/report/internal/schemas/diff-coverage-v1.schema.json' with { type: 'json' };
import metricCatalog from '@repometry/report/internal/schemas/metric-catalog-v1.schema.json' with { type: 'json' };
import reportSchema from '@repometry/report/internal/schemas/report-v2.schema.json' with { type: 'json' };
import pullReviewSchema from '@repometry/report/internal/schemas/pull-review-v2.schema.json' with { type: 'json' };
import { decodeViewerSummary } from '@repometry/report/internal/json/wire/viewer-summary.js';
import type { ViewerSummary } from '@repometry/report/internal/json/wire/viewer-summary.js';

const cli = resolve('target/main/ts/cli/main.js');
const identity = { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' };

function git(root: string, args: readonly string[]): string {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', env: { ...process.env, ...identity } });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

async function write(root: string, files: Readonly<Record<string, string>>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
}

/** A repository whose `main` holds the files, checked out on a new `feature` branch. */
async function project(t: TestContext, files: Readonly<Record<string, string>>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'repometry-review-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  git(root, ['init', '-q', '-b', 'main']);
  await write(root, files);
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'base']);
  git(root, ['checkout', '-q', '-b', 'feature']);
  return root;
}

async function change(root: string, files: Readonly<Record<string, string>>): Promise<void> {
  await write(root, files);
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'change']);
}

function review(root: string, args: readonly string[] = ['main'], env: NodeJS.ProcessEnv = {}) {
  const result = spawnSync(process.execPath, [cli, 'review', ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, ...env } });
  const parsed = result.stdout.trim().startsWith('{') ? JSON.parse(result.stdout) as {
    number: number | null; issues: { effect: string; before: number | null; finding: { anchor?: string } }[]; notes: { message: string }[];
  } : undefined;
  return { ...result, review: parsed };
}

function branchy(name: string, count: number, body = 'total++'): string {
  const steps = Array.from({ length: count }, (_, index) => `  if (v === ${index}) ${body};`);
  return [`export function ${name}(v) {`, '  let total = 0;', ...steps, '  return total;', '}', ''].join('\n');
}

test('raising a function\'s complexity from 17 to 19 fails with one worsened issue', async t => {
  const root = await project(t, { 'src/run.js': branchy('run', 17),
    'repometry.config.json': JSON.stringify({ exclude: ['src/run.js'] }) });
  await change(root, { 'src/run.js': branchy('run', 19) });
  const configured = review(root);
  assert.equal(configured.status, 0, configured.stderr);
  assert.deepEqual(configured.review?.issues, []);
  const result = review(root, ['main', '--exclude', 'docs/**']);
  assert.equal(result.status, 3, result.stderr);
  const validate = new Ajv2020({ schemas: [diffCoverageSchema, metricCatalog, reportSchema] }).compile(pullReviewSchema);
  assert.ok(validate(result.review), JSON.stringify(validate.errors));
  assert.deepEqual(result.review?.issues.map(issue => [issue.effect, issue.before, issue.finding.anchor]), [['worsened', 17, 'run']]);
  await writeFile(join(root, 'gate-settings.json'), JSON.stringify({ maxNewIssues: 1 }));
  const allowed = review(root, ['main', '--config', 'gate-settings.json']);
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.deepEqual(allowed.review?.issues, result.review?.issues);
});

test('a review of the checked-out HEAD says that uncommitted changes are not reviewed', async t => {
  const root = await project(t, { 'src/run.js': branchy('run', 2) });
  await change(root, { 'src/run.js': branchy('run', 3) });
  const note = 'Uncommitted changes are not reviewed; commit them first.\n';
  for (const args of [['main'], ['main', 'HEAD'], ['main..']]) assert.ok(!review(root, args).stderr.includes(note), args.join(' '));
  await write(root, { 'src/run.js': branchy('run', 4), 'untracked.js': '' });
  for (const args of [['main'], ['main', 'HEAD'], ['main..']]) {
    const result = review(root, args);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stderr.includes(note), args.join(' '));
  }
  assert.ok(!review(root, ['main', 'feature']).stderr.includes(note));
});

test('editing a line inside an already complex function is touched only', async t => {
  const root = await project(t, { 'src/run.js': branchy('run', 31) });
  await change(root, { 'src/run.js': branchy('run', 31).replace('if (v === 5) total++;', 'if (v === 5) total += 1;') });
  const result = review(root);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.review?.issues.map(issue => issue.effect), ['touched']);
});

test('renaming a file and moving a function within a file add no new issues', async t => {
  const small = 'export function small() {\n  return 1;\n}\n';
  const root = await project(t, { 'src/run.js': branchy('run', 31), 'src/pair.js': `${branchy('big', 31)}${small}` });
  git(root, ['mv', 'src/run.js', 'src/main.js']);
  await change(root, { 'src/pair.js': `${small}${branchy('big', 31)}` });
  const result = review(root);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.review?.issues.filter(issue => issue.effect === 'new'), []);
});

test('a review export carries the head inspection\'s languages, then the base\'s it lacks, and each changed file\'s on both sides', async t => {
  const root = await project(t, { 'src/run.ts': 'export const a = 1;\n', 'config/settings.json': '{\n  "name": "x",\n  "value": 1\n}\n',
    'package-lock.json': '{ "lockfileVersion": 3 }\n', 'gone.yaml': 'a: 1\n', 'README.md': '# Read me\n' });
  git(root, ['mv', 'config/settings.json', 'config/settings.yaml']);
  git(root, ['rm', '-q', 'gone.yaml']);
  await change(root, { 'src/run.ts': 'export const a = 2;\n', 'package-lock.json': '{ "lockfileVersion": 4 }\n' });
  const html = join(root, 'export');
  const result = review(root, ['main', '--html', html]);
  assert.ok(result.status === 0 || result.status === 3, result.stderr);
  const { change: bundle } = decodeViewerSummary(JSON.parse(await readFile(join(html, 'summary.json'), 'utf8'))) as ViewerSummary;
  const ids = bundle!.languages!.map(language => language.id);
  const named = (index: number | undefined) => index === undefined ? undefined : ids[index];
  const sides = Object.fromEntries(bundle!.files.map(file => [file.path ?? file.previous, [named(file.language), named(file.previousLanguage)]]));
  assert.deepEqual(sides, { 'src/run.ts': ['typescript', 'typescript'], 'config/settings.yaml': ['yaml', 'json'],
    'package-lock.json': ['lockfile', 'lockfile'], 'gone.yaml': [undefined, 'yaml'] });
  // The unchanged README's language is the head's too; JSON, read only from the renamed file's base side, comes last.
  assert.deepEqual(ids.slice(0, -1).sort(), ['lockfile', 'markdown', 'typescript', 'yaml']);
  assert.equal(ids.at(-1), 'json');
  assert.ok(bundle!.languages!.find(language => language.id === 'typescript')?.syntax, 'the head inspection\'s syntax is carried');
});

test('editing the configuration adds a note', async t => {
  const root = await project(t, { 'src/run.js': branchy('run', 3), 'repometry.config.json': '{ "exclude": [] }\n' });
  await change(root, { 'repometry.config.json': '{ "exclude": ["docs/**"] }\n' });
  const result = review(root);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.review?.notes.map(note => note.message),
    ["repometry.config.json changes in this pull request. The review uses the merge base configuration."]);
});

test('review measures the same changed lines from Cobertura and LCOV', async t => {
  const root = await project(t, { 'src/run.js': 'export const first = 1;\n' });
  await change(root, { 'src/run.js': 'export const first = 1;\nexport const second = 2;\nexport const third = 3;\n' });
  await writeFile(join(root, 'coverage.info'), 'SF:src/run.js\nDA:1,1\nDA:2,1\nDA:3,0\nend_of_record');
  await writeFile(join(root, 'coverage.xml'), '<coverage><packages><package><classes><class filename="src/run.js"><lines>'
    + '<line number="1" hits="1"/><line number="2" hits="1"/><line number="3" hits="0"/>'
    + '</lines></class></classes></package></packages></coverage>');
  const lcov = review(root, ['main', '--import', 'lcov=coverage.info']);
  const cobertura = review(root, ['main', '--import', 'cobertura=coverage.xml']);
  assert.equal(lcov.status, 0, lcov.stderr);
  assert.equal(cobertura.status, 0, cobertura.stderr);
  const expected = JSON.parse(lcov.stdout).coverage;
  const reported = JSON.parse(cobertura.stdout).coverage;
  assert.deepEqual({ covered: expected.covered, total: expected.total }, { covered: 1, total: 2 });
  assert.deepEqual(reported, expected);
});

test('review leaves the store alone and needs no saved inspection', async t => {
  const root = await project(t, { 'src/run.js': branchy('run', 3) });
  await change(root, { 'src/run.js': branchy('run', 4) });
  const result = review(root);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!(await readdir(root)).includes('.repometry'), 'no store is written');
});

test('a change with no commits of its own passes', async t => {
  const root = await project(t, { 'src/run.js': branchy('run', 31) });
  const result = review(root);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.review?.issues, []);
});

test('a checkout without the base history explains how to fetch it', async t => {
  const origin = await project(t, { 'src/run.js': branchy('run', 3) });
  await change(origin, { 'src/run.js': branchy('run', 4) });
  git(origin, ['checkout', '-q', 'main']);
  await change(origin, { 'README.md': 'main moved on\n' });
  const shallow = await mkdtemp(join(tmpdir(), 'repometry-shallow-'));
  t.after(() => rm(shallow, { recursive: true, force: true }));
  assert.equal(spawnSync('git', ['clone', '-q', '--depth', '1', '--branch', 'feature', `file://${origin}`, shallow]).status, 0);
  git(shallow, ['fetch', '-q', '--depth', '1', 'origin', 'main:main']);
  const result = review(shallow);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /full Git checkout/);
});

test('scanner imports and removed options are refused', async t => {
  const root = await project(t, { 'src/run.js': branchy('run', 3) });
  const sarif = review(root, ['main', '--import', 'sarif=results.sarif']);
  assert.equal(sarif.status, 1);
  assert.match(sarif.stderr, /review compares both sides of a change; scanner imports apply to full inspections only/);
  for (const option of [['--max-coverage-drop', '1'], ['--baseline-store', '.']]) {
    const refused = review(root, ['main', ...option]);
    assert.equal(refused.status, 1, option[0]);
    assert.match(refused.stderr, new RegExp(option[0]!.slice(2)));
  }
});

test('under --ci github the pull request number comes from the event', async t => {
  const root = await project(t, { 'src/run.js': branchy('run', 3) });
  await change(root, { 'src/run.js': branchy('run', 4) });
  const files = await mkdtemp(join(tmpdir(), 'repometry-github-'));
  t.after(() => rm(files, { recursive: true, force: true }));
  const [event, summary] = ['event.json', 'summary'].map(name => join(files, name));
  await writeFile(event!, JSON.stringify({ pull_request: { number: 42 } }));
  const result = review(root, ['main', '--ci', 'github'],
    { GITHUB_EVENT_PATH: event, GITHUB_OUTPUT: undefined, GITHUB_STEP_SUMMARY: summary, GITHUB_WORKSPACE: root });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.review?.number, 42);
});

function route(path: string, count: number): string {
  const steps = Array.from({ length: count }, (_, index) => `  if (v === ${index}) total++;`);
  return [`app.get('${path}', v => {`, '  let total = 0;', ...steps, '  return total;', '});', ''].join('\n');
}

test('simplifying one of several unnamed handlers improves it and leaves the others alone', async t => {
  const root = await project(t, { 'src/routes.js': `${route('/a', 20)}${route('/b', 25)}` });
  await change(root, { 'src/routes.js': `${route('/a', 10)}${route('/b', 25)}` });
  const result = review(root);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.review?.issues.map(issue => [issue.effect, issue.before]), [['improved', 20]]);
});

test('renaming a complex function keeps its issue', async t => {
  const root = await project(t, { 'src/run.js': branchy('run', 31) });
  await change(root, { 'src/run.js': branchy('execute', 31) });
  const result = review(root);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.review?.issues.map(issue => [issue.effect, issue.finding.anchor]), [['touched', 'execute']]);
});

test('a default shallow checkout without the base branch explains how to fetch it', async t => {
  const origin = await project(t, { 'src/run.js': branchy('run', 3) });
  await change(origin, { 'src/run.js': branchy('run', 4) });
  const shallow = await mkdtemp(join(tmpdir(), 'repometry-shallow-'));
  t.after(() => rm(shallow, { recursive: true, force: true }));
  assert.equal(spawnSync('git', ['clone', '-q', '--depth', '1', '--branch', 'feature', `file://${origin}`, shallow]).status, 0);
  const result = review(shallow, ['origin/main']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /origin\/main.*full Git checkout/s);
});
