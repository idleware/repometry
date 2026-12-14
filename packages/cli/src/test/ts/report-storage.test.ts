import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { definitions } from '@repometry/core/internal/model/measurement.js';
import { recoveredSourceOperation } from '@repometry/core/internal/model/report.js';
import { GitReportReader } from '../../main/ts/api/git/git-reader.js';
import { LocalReportStore, rangeSaveSession } from '@repometry/report/internal/json/store/local-store.js';
import { commitSummary } from '@repometry/report/internal/json/projections/commit-summary.js';
import { legacyStoredReportSchema, ObjectError, objectPath, storedReportSchema } from '@repometry/report/internal/json/store/report-tree.js';
import { checkStore } from '@repometry/report/internal/json/store/store-check.js';
import { readStoredReport, reportSchema } from '@repometry/report/internal/json/validation/report.js';
import { validateSummaryIndex, validateSummaryRow } from '@repometry/report/internal/json/validation/summary-validation.js';
import { packJson } from '@repometry/report/internal/json/wire/compact-json.js';
import type { Report } from '@repometry/report/internal/json/validation/report.js';

function report(char: string, committedAt: string, lines: number): Report {
  return {
    schema: reportSchema, subject: { kind: 'commit', id: char.repeat(40) },
    generatedAt: '2026-11-21T09:00:00.000Z',
    committedAt,
    appliedConfig: { profile: 'fixture' },
    definitions: { [definitions.lines]: 'Physical lines' },
    status: 'complete', scope: { files: 1, parsed: 1 },
    measurements: [{ definition: definitions.lines, target: 'file', path: 'src/nested/component.ts', value: lines }],
    diagnostics: [],
  };
}

function detailed(char: string, lines: number): Report {
  const base = report(char, '2026-01-01T00:00:00.000Z', lines);
  const path = 'src/nested/component.ts';
  return {
    ...base,
    appliedConfig: { profile: 'fixture', churnWindow: { endingAt: base.committedAt, commits: lines }, coverage: null },
    definitions: { ...base.definitions, [definitions.complexity]: 'Cyclomatic complexity' },
    measurements: [
      ...base.measurements,
      { definition: definitions.lines, target: 'file', path: 'README.md', value: 3 },
      { definition: definitions.complexity, target: 'function', path, line: 2, column: 1, name: 'render', value: 4 },
      { definition: definitions.lines, target: 'repository', value: lines + 3 },
      { definition: definitions.lines, target: 'file', path: 'src/nested/component.ts.map', value: 1 },
    ],
    findings: [
      { tool: 'lint', rule: 'structure', category: 'lint', level: 'low', path, line: 1, message: 'Keep detail', related: [{ path, line: 2, endLine: 5 }],
        value: 17, limit: 15, anchor: 'render' },
      { tool: 'lint', rule: 'setup', category: 'lint', level: 'unknown', message: 'Repository-wide' },
    ],
    ruleSkips: [{ path: 'README.md', plugin: 'lint', rules: ['structure'], reason: 'unmeasured' }],
    pluginData: {
      metrics: [], measured: [], rules: [],
      products: {
        'repometry.lcov-lines/v1': [{ operation: 'lcov/lines', value: { [path]: { covered: [[1, 2]], uncovered: [] } } }],
        'fixture.per-file/v1': [{ operation: 'fixture', path, value: { tokens: lines } }],
      },
      inventory: [
        { path: 'README.md', lines: 3, language: 'markdown', analysed: false },
        { path, lines, bytes: lines * 10, language: 'typescript', analysed: true },
        { path: 'src/nested/component.ts.map', lines: 1, language: 'json', analysed: false },
      ],
    },
  };
}

async function objectCount(store: string): Promise<number> {
  return (await new LocalReportStore(store).objects.ids()).length;
}

test('stored reports keep file rows in shared objects and read back exactly', async t => {
  const output = await mkdtemp(join(tmpdir(), 'repometry-storage-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const store = new LocalReportStore(output);
  const original = detailed('a', 20);
  await store.save(original);
  const saved = await readFile(join(output, 'commits', original.subject.id, 'report.json'), 'utf8');
  assert.ok(!saved.includes('"render"') && !saved.includes('Keep detail') && !saved.includes('tokens'), 'file rows live in objects');
  assert.equal(saved.split('src/nested/component.ts').length - 1, 1, 'line coverage stays one product per commit');
  assert.equal(JSON.stringify(await store.read(original.subject)), JSON.stringify(original));
  assert.deepEqual(await store.read(original.subject), original);

  // The next commit changes one file: only that file's rows and its directory are new objects.
  const before = await objectCount(output);
  const next: Report = { ...original, subject: { kind: 'commit', id: 'b'.repeat(40) },
    measurements: original.measurements.map(row => row.path === 'README.md' ? { ...row, value: 4 } : row) };
  await store.save(next);
  assert.equal(await objectCount(output) - before, 2);
  assert.equal(JSON.stringify(await store.read(next.subject)), JSON.stringify(next));
  assert.deepEqual((await store.list()).map(item => item.subject.id).sort(), ['a'.repeat(40), 'b'.repeat(40)]);
});

test('a range reuses stable rows and restores removed objects without changing the saved bytes', async t => {
  const output = await mkdtemp(join(tmpdir(), 'repometry-range-save-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const serial = new LocalReportStore(join(output, 'serial'));
  const parallel = new LocalReportStore(join(output, 'range'));
  const save = rangeSaveSession();
  const base = detailed('a', 20);
  const path = 'src/"path": escaped.ts';
  const stable = Array.from({ length: 10_010 }, (_, index) => Object.freeze({
    definition: definitions.complexity, target: 'function' as const, path, value: index % 17, line: index + 1,
    name: `Function with a quoted path ${JSON.stringify(path)}`,
  }));
  const mutable = { definition: definitions.lines, target: 'file' as const, path: 'mutable.ts', value: 7 };
  const first: Report = { ...base, measurements: [...base.measurements, ...stable, mutable], pluginData: { ...base.pluginData!,
    metrics: [{ id: definitions.complexity, label: 'Complexity', unit: 'count', scope: 'file', aggregate: 'max',
      better: 'lower', group: 'Maintainability' }], measured: [definitions.complexity] } };
  const next: Report = { ...first, subject: { kind: 'commit', id: 'b'.repeat(40) },
    measurements: [mutable, ...stable, ...base.measurements] };

  await serial.save(first, { deferSummary: true });
  await save(() => parallel.save(first, { deferSummary: true }));
  const objects = await serial.objects.ids();
  const contents = await Promise.all(objects.map(id => serial.objects.bytes(id)));
  const removed = objects[contents.findIndex(bytes => bytes?.includes('Function with a quoted path'))];
  assert.ok(removed);
  await rm(join(output, 'range', objectPath(removed)));
  mutable.value = 11;
  await serial.save(next, { deferSummary: true });
  await save(() => parallel.save(next, { deferSummary: true }));

  // Old custom JSON representations still take the checked normalization path.
  const fallback: Report = { ...next, subject: { kind: 'commit', id: 'c'.repeat(40) },
    appliedConfig: { ...next.appliedConfig, churnWindow: undefined } };
  await serial.save(fallback, { deferSummary: true });
  await save(() => parallel.save(fallback, { deferSummary: true }));

  const sum: Report = { ...next, subject: { kind: 'commit', id: 'd'.repeat(40) },
    pluginData: { ...next.pluginData!, metrics: [{ ...next.pluginData!.metrics[0]!, aggregate: 'sum' }] } };
  await serial.save(sum, { deferSummary: true });
  await save(() => parallel.save(sum, { deferSummary: true }));
  await Promise.all([serial.refreshSummary(), parallel.refreshSummary()]);

  for (const { subject } of [first, next, fallback, sum]) assert.equal(await serial.text(subject), await parallel.text(subject));
  const ids = await serial.objects.ids();
  assert.deepEqual([...(await parallel.objects.ids())].sort(), [...ids].sort());
  for (const id of ids) assert.deepEqual(await serial.objects.bytes(id), await parallel.objects.bytes(id), id);
  assert.deepEqual(await readFile(join(output, 'serial', 'summary.json')), await readFile(join(output, 'range', 'summary.json')));
  const changed: Report = { ...next, definitions: { [definitions.lines]: 'Physical lines' } };
  await assert.rejects(save(() => parallel.save(changed, { deferSummary: true })), /Unknown measurement definition/);
});

test('recovered scope survives compact and stored reports and is available in commit summaries', async t => {
  const output = await mkdtemp(join(tmpdir(), 'repometry-recovered-scope-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const original: Report = {
    ...report('a', '2026-01-01T00:00:00.000Z', 20),
    scope: { files: 1, parsed: 1, recovered: 1 },
    diagnostics: [{ operation: recoveredSourceOperation, state: 'partial', path: 'src/nested/component.ts',
      message: 'Unexpected syntax at line 15. Declarations omitted: 1.' }],
  };
  const store = new LocalReportStore(output);
  const compact = JSON.stringify(packJson(original));
  assert.deepEqual(await readStoredReport(compact, original.subject, store.objects.source()), original);
  await store.save(original);
  const reopened = new LocalReportStore(output);
  assert.equal(JSON.stringify(await reopened.read(original.subject)), JSON.stringify(original));
  const row = { ...commitSummary(original), revision: (await reopened.exportReader().read(original.subject)).revision };
  assert.equal(row.recovered, 1);
  assert.deepEqual(await reopened.listSummaries(), [row]);
  const index: unknown = JSON.parse(await readFile(join(output, 'summary.json'), 'utf8'));
  assert.ok(validateSummaryIndex(index));
  assert.equal(index.commits[0]?.recovered, 1);
  assert.equal(validateSummaryRow({ ...row, recovered: 0 }), false);
  assert.equal(validateSummaryRow({ ...row, recovered: 2 }), false);
  assert.equal(validateSummaryIndex({ ...index, commits: [{ ...row, recovered: 2 }] }), false);
  assert.equal(Object.hasOwn(commitSummary(report('b', '2026-01-01T00:00:00.000Z', 20)), 'recovered'), false);
});

test('stored reports reject an edit that moves rows between files', async t => {
  const output = await mkdtemp(join(tmpdir(), 'repometry-storage-revision-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const store = new LocalReportStore(output);
  const original = report('a', '2026-01-01T00:00:00.000Z', 20);
  const first = original.measurements[0]!;
  const second = { ...first, path: 'src/other.ts', value: 7 };
  await store.save({ ...original, measurements: [first, second] });
  const file = join(output, 'commits', original.subject.id, 'report.json');
  const text = await readFile(file, 'utf8');
  assert.match(text, /"measurements":\[\[0,2\]\]/);
  await writeFile(file, text.replace('"measurements":[[0,2]]', '"measurements":[[1,1],[0,1]]'));
  await assert.rejects(store.read(original.subject), /Report revision mismatch/);
});

test('legacy and versioned revisions coexist and versioned reads verify cached objects', async t => {
  const output = await mkdtemp(join(tmpdir(), 'repometry-store-versions-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const store = new LocalReportStore(output);
  const current = detailed('a', 20);
  const older = { ...current, subject: { kind: 'commit' as const, id: 'b'.repeat(40) } };
  await store.save(current);
  await store.save(older);
  const currentText = await store.text(current.subject);
  const currentEnvelope = JSON.parse(currentText);
  assert.equal(currentEnvelope.schema, storedReportSchema);
  const legacyEnvelope = JSON.parse(await store.text(older.subject));
  legacyEnvelope.schema = legacyStoredReportSchema;
  legacyEnvelope.summary.revision = commitSummary(older).revision;
  const legacyText = `${JSON.stringify(legacyEnvelope)}\n`;
  await writeFile(join(output, 'commits', older.subject.id, 'report.json'), legacyText);
  await store.refreshSummary();
  assert.equal(await store.text(older.subject), legacyText);
  const revisions = new Map((await store.listSummaries()).map(row => [row.sha, row.revision]));
  assert.equal(revisions.get(current.subject.id), currentEnvelope.summary.revision);
  assert.equal(revisions.get(older.subject.id), legacyEnvelope.summary.revision);
  assert.deepEqual(await store.read(older.subject), older);
  assert.deepEqual(await store.read(current.subject), current);
  await store.save(current);
  assert.equal(await store.text(current.subject), currentText);

  // The legacy digest covers the decoded report and tolerates whitespace in objects. The new digest authenticates
  // referenced object bytes, even if a legacy read has put those bytes into the reader's cache.
  const path = join(output, objectPath(currentEnvelope.profile));
  await writeFile(path, `${await readFile(path, 'utf8')}\n`);
  const reopened = new LocalReportStore(output);
  assert.deepEqual(await reopened.read(older.subject), older);
  await assert.rejects(reopened.read(current.subject), new RegExp(`Report object ${currentEnvelope.profile} is corrupt`));
});

test('store check finds missing and corrupt objects and repairs them from a copy or a new save', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-store-check-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const output = join(directory, 'store');
  const copy = join(directory, 'copy');
  const store = new LocalReportStore(output);
  const original = detailed('a', 20);
  await store.save(original);
  await store.save({ ...original, subject: { kind: 'commit', id: 'b'.repeat(40) } });
  await new LocalReportStore(copy).save(original);
  assert.deepEqual((await checkStore(output)).problems, []);
  const cli = resolve('target/main/ts/cli/main.js');
  const check = (...args: string[]) => spawnSync(process.execPath, [cli, 'store', 'check', ...args],
    { cwd: directory, encoding: 'utf8' });
  assert.equal(check('--store', output).status, 0);
  assert.equal(check('--store', 'git:').status, 1);

  const stored = JSON.parse(await readFile(join(output, 'commits', original.subject.id, 'report.json'), 'utf8'));
  const tree = join(output, objectPath(stored.tree));
  await rm(tree);
  await writeFile(join(output, objectPath(stored.profile)), 'not JSON');
  await assert.rejects(store.read(original.subject), (error: unknown) => error instanceof ObjectError);
  const damaged = await checkStore(output);
  const checked = check('--store', output);
  assert.equal(checked.status, 3, checked.stderr);
  const orderObjects = ({ objects, ...problem }: typeof damaged.problems[number]) =>
    ({ ...problem, objects: objects && [...objects].sort() });
  assert.deepEqual(JSON.parse(checked.stdout).problems.map(orderObjects), damaged.problems.map(orderObjects));
  assert.deepEqual(damaged.problems.map(item => item.problem).sort(), ['missing-objects', 'missing-objects']);
  assert.ok(damaged.problems.every(item => item.objects?.includes(stored.tree) && item.objects.includes(stored.profile)));
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  for (const id of await store.objects.ids()) await utimes(join(output, objectPath(id)), old, old);
  assert.equal((await checkStore(output, {})).repaired?.removed, 0, 'objects under a missing directory stay');

  const repaired = await checkStore(output, { from: new LocalReportStore(copy).objects.source() });
  assert.equal(repaired.repaired?.restored, 2);
  assert.deepEqual(repaired.problems, []);
  assert.equal(JSON.stringify(await store.read(original.subject)), JSON.stringify(original));

  // Saving the same report again restores what it references, as `repometry analyze` does.
  await rm(tree);
  await store.save(original);
  assert.deepEqual((await checkStore(output)).problems, []);
});

test('store check fails for a missing store and accepts an existing empty directory', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-missing-store-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const cli = resolve('target/main/ts/cli/main.js');
  const check = (...args: string[]) => spawnSync(process.execPath, [cli, 'store', 'check', ...args],
    { cwd: directory, encoding: 'utf8' });
  const missing = join(directory, 'missing');
  const cases = [
    { options: ['--store', missing], store: missing },
    { options: ['--store', missing, '--repair'], store: missing },
    { options: ['-C', missing], store: join(missing, '.repometry') },
  ];
  for (const { options, store } of cases) {
    const result = check(...options);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stderr, `repometry: No report store at ${store}. Run repometry analyze first.\n`);
    assert.equal(result.stdout, '');
  }
  await assert.rejects(lstat(missing), { code: 'ENOENT' });

  const file = join(directory, 'not-a-directory');
  await writeFile(file, 'test');
  const invalid = check('--store', file);
  assert.equal(invalid.status, 1, invalid.stderr);
  assert.ok(invalid.stderr.includes(file), invalid.stderr);

  await mkdir(missing);
  const empty = check('--store', missing, '--repair');
  assert.equal(empty.status, 0, empty.stderr);
  const result = JSON.parse(empty.stdout);
  assert.equal(result.summary, 'current');
  assert.deepEqual(result.problems, []);
});

test('single-file reports stay valid next to reports with objects, and repair removes old unreferenced objects', async t => {
  const output = await mkdtemp(join(tmpdir(), 'repometry-store-mixed-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const store = new LocalReportStore(output);
  const older = detailed('a', 20);
  const single = join(output, 'commits', older.subject.id, 'report.json');
  const { schema, strings, shapes, data } = packJson(older);
  const text = `{"schema":"${schema}","summary":${JSON.stringify(commitSummary(older))},\n${JSON.stringify({ strings, shapes, data }).slice(1)}\n`;
  await mkdir(dirname(single), { recursive: true });
  await writeFile(single, text);
  const newer = { ...detailed('b', 21), committedAt: '2026-02-01T00:00:00.000Z' };
  await store.save(newer);
  assert.deepEqual(await store.read(older.subject), older);
  assert.deepEqual(await store.read(newer.subject), newer);
  assert.deepEqual((await store.listSummaries()).map(row => row.sha), [newer.subject.id, older.subject.id]);
  const mixed = await checkStore(output);
  assert.deepEqual(mixed.problems, []);
  assert.equal(mixed.summary, 'current');

  await store.save({ ...newer, measurements: [{ ...newer.measurements[0]!, value: 22 }] });
  const unused = await checkStore(output);
  assert.ok(unused.unreferenced > 0);
  assert.equal((await checkStore(output, {})).repaired?.removed, 0, 'recent objects may belong to a save in progress');
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  for (const id of await store.objects.ids()) await utimes(join(output, objectPath(id)), old, old);
  assert.equal((await checkStore(output, {})).repaired?.removed, unused.unreferenced);
  assert.deepEqual((await checkStore(output)).problems, []);
  assert.equal(await readFile(single, 'utf8'), text, 'a single-file report is never rewritten');
});

test('a storage branch reads straight from Git, with or without its summary.json', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-storage-git-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new LocalReportStore(directory);
  const older = detailed('a', 20);
  const newer = { ...detailed('b', 21), committedAt: '2026-02-01T00:00:00.000Z' };
  await Promise.all([older, newer].map(report => store.save(report, { deferSummary: true })));
  await store.refreshSummary();
  const manifest = join(directory, 'manifest.json');
  const expected = '{\n  "schema": "urn:repometry:schema:metabranch:1"\n}\n';
  assert.equal(await readFile(manifest, 'utf8'), expected);
  const git = (...args: string[]) => {
    const result = spawnSync('git', args, { cwd: directory, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init', '-q');
  git('add', '-A');
  const tree = git('write-tree');
  const reader = new GitReportReader(directory, tree);
  assert.deepEqual(await reader.read(older.subject), older);
  assert.deepEqual(await reader.list(), await store.list());
  const rows = (await store.listSummaries()).map(({ sha, revision }) => [sha, revision]);
  assert.deepEqual((await reader.listSummaries()).map(({ sha, revision }) => [sha, revision]), rows);
  await assert.rejects(reader.read({ kind: 'commit', id: 'c'.repeat(40) }), { code: 'ENOENT' });
  await assert.rejects(new GitReportReader(directory, 'no-such-branch').listSummaries(), /no-such-branch is not a commit or tree/);

  await writeFile(manifest, JSON.stringify(JSON.parse(expected)));
  await store.save(older);
  assert.equal(await readFile(manifest, 'utf8'), JSON.stringify(JSON.parse(expected)));
  await rm(manifest);
  assert.deepEqual((await checkStore(directory)).problems, []);
  assert.deepEqual(await store.read(older.subject), older);
  git('rm', '--cached', '-q', 'manifest.json');
  await assert.rejects(new GitReportReader(directory, git('write-tree')).listSummaries(), /No Repometry manifest/);
  await store.save(newer);
  assert.equal(await readFile(manifest, 'utf8'), expected);
  git('add', 'manifest.json');

  // A branch without summary.json lists history from each report's first line.
  git('rm', '--cached', '-q', 'summary.json');
  const withoutSummary = new GitReportReader(directory, git('write-tree'));
  assert.deepEqual((await withoutSummary.listSummaries()).map(({ sha, revision }) => [sha, revision]), rows);

  const stored = JSON.parse(await readFile(join(directory, 'commits', older.subject.id, 'report.json'), 'utf8'));
  git('rm', '--cached', '-q', objectPath(stored.tree));
  await assert.rejects(new GitReportReader(directory, git('write-tree')).read(older.subject), (error: unknown) => error instanceof ObjectError);
});

test('summary includes current uncompressed reports and reinspection updates the old point in place', async t => {
  const output = await mkdtemp(join(tmpdir(), 'repometry-summary-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const store = new LocalReportStore(output);
  const older = report('a', '2026-01-01T00:00:00.000Z', 12);
  const newer = report('b', '2026-02-01T00:00:00.000Z', 19);
  const third = report('c', '2026-03-01T00:00:00.000Z', 30);
  const legacy = join(output, 'commits', older.subject.id);
  await mkdir(legacy, { recursive: true });
  await writeFile(join(legacy, 'report.json'), JSON.stringify(older, null, 2));
  const history = async () => JSON.parse(await readFile(join(output, 'summary.json'), 'utf8')).commits
    .map(({ sha, lines }: { sha: string; lines: number }) => [sha[0], lines]);
  await Promise.all([store.save(newer), new LocalReportStore(output).save(third)]);
  assert.deepEqual(await history(), [['c', 30], ['b', 19], ['a', 12]]);
  await store.save({ ...older, generatedAt: '2026-11-22T09:00:00.000Z',
    measurements: [{ ...older.measurements[0]!, value: 13 }] });
  assert.deepEqual(await history(), [['c', 30], ['b', 19], ['a', 13]]);
  await store.save({ ...newer, subject: { kind: 'working-tree', id: 'd'.repeat(64) } });
  assert.deepEqual(await history(), [['c', 30], ['b', 19], ['a', 13]]);
  const empty = report('e', '2026-01-01T00:00:00.000Z', 0);
  await store.save({ ...empty, committedAt: '2025-01-01T00:00:00.000Z', appliedConfig: { profile: 'js-ts/v1' },
    generatedAt: '2026-11-22T09:00:00.000Z', scope: { files: 0, parsed: 0 }, measurements: [], status: 'not-applicable' });
  assert.deepEqual(await history(), [['c', 30], ['b', 19], ['a', 13], ['e', null]]);
});

test('summary does not read a symlink to another report store', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-summary-link-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, 'original');
  const target = join(directory, 'other');
  await new LocalReportStore(source).save(report('a', '2026-01-01T00:00:00.000Z', 20));
  await mkdir(target);
  await symlink(join(source, 'commits'), join(target, 'commits'));
  await assert.rejects(new LocalReportStore(target).listSummaries(), /Expected a directory/);
});

test('a legacy timestamp or inconsistent duplication counts do not prevent other reports from being indexed', async t => {
  const output = await mkdtemp(join(tmpdir(), 'repometry-summary-compat-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const store = new LocalReportStore(output);
  const older = report('a', '2026-01-01T00:00:00.000Z', 5);
  const legacy: Report = {
    ...older, generatedAt: 'unknown',
    definitions: { ...older.definitions, [definitions.codeLines]: 'Code lines', [definitions.duplicatedLines]: 'Duplicated lines' },
    measurements: [...older.measurements,
      { ...older.measurements[0]!, definition: definitions.codeLines },
      { ...older.measurements[0]!, definition: definitions.duplicatedLines, value: 6 }],
  };
  await store.save(legacy);
  await store.save(report('b', '2026-02-01T00:00:00.000Z', 9));
  const summaries = await store.listSummaries();
  assert.equal(summaries.length, 2);
  assert.equal(summaries[1]?.quality.duplication?.ratio, null);
  assert.deepEqual(await store.read(legacy.subject), legacy);
});

test('older cached zero grades are recalculated from the saved inspection', async t => {
  const output = await mkdtemp(join(tmpdir(), 'repometry-summary-grade-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const store = new LocalReportStore(output);
  const base = report('a', '2026-01-01T00:00:00.000Z', 5);
  const original = { ...base, findings: [],
    definitions: { ...base.definitions, [definitions.codeLines]: 'Code lines' },
    measurements: [...base.measurements, { ...base.measurements[0]!, definition: definitions.codeLines }] };
  await store.save(original);
  const path = join(output, 'commits', base.subject.id, 'report.json');
  const [header, ...body] = (await readFile(path, 'utf8')).split('\n');
  const envelope = JSON.parse(header!.slice(0, -1) + '}');
  envelope.summary.quality.maintainability = { smells: 0, effortMinutes: 0, debtRatio: null, grade: null };
  await writeFile(path, [JSON.stringify(envelope).slice(0, -1) + ',', ...body].join('\n'));
  assert.equal((await store.listSummaries())[0]?.quality.maintainability, null);
});

test('range saves expose complete commit reports before publishing the combined summary', async t => {
  const output = await mkdtemp(join(tmpdir(), 'repometry-deferred-summary-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const store = new LocalReportStore(output);
  const first = report('a', '2026-01-01T00:00:00.000Z', 20);
  const second = report('b', '2026-02-01T00:00:00.000Z', 30);
  await store.save(first, { deferSummary: true });
  assert.deepEqual(await store.read(first.subject), first);
  await assert.rejects(readFile(join(output, 'summary.json')), { code: 'ENOENT' });
  await store.save(second, { deferSummary: true });
  await store.refreshSummary();
  const summary = JSON.parse(await readFile(join(output, 'summary.json'), 'utf8'));
  assert.deepEqual(summary.commits.map(({ sha }: { sha: string }) => sha), [second.subject.id, first.subject.id]);
});

test('a subject folder whose report is not published yet is a subject without a report, and list leaves it out', async t => {
  const output = await mkdtemp(join(tmpdir(), 'repometry-unpublished-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const store = new LocalReportStore(output);
  const saved = report('a', '2026-01-01T00:00:00.000Z', 5);
  await store.save(saved);
  const pending = { kind: 'commit', id: 'b'.repeat(40) } as const;
  await mkdir(join(output, 'commits', pending.id));
  assert.deepEqual((await store.subjects()).map(subject => subject.id).sort(), [saved.subject.id, pending.id]);
  assert.deepEqual(await store.list(), [saved]);
  assert.equal(await store.hasReport(pending), false);
  assert.equal(await store.hasReport(saved.subject), true);
  await assert.rejects(store.read(pending), { code: 'ENOENT' });
  // A folder that is no folder, or a report that is no file, is not a published report either, and a report is never read through it.
  const blocked = { kind: 'commit', id: 'c'.repeat(40) } as const;
  await writeFile(join(output, 'commits', blocked.id), 'not a folder');
  assert.equal(await store.hasReport(blocked), false);
  assert.deepEqual((await store.subjects()).map(subject => subject.id).sort(), [saved.subject.id, pending.id]);
  const odd = { kind: 'commit', id: 'd'.repeat(40) } as const;
  await mkdir(join(output, 'commits', odd.id, 'report.json'), { recursive: true });
  assert.equal(await store.hasReport(odd), false);
  const expected = new RegExp(`Expected a report file: ${join(output, 'commits', odd.id, 'report.json')}`);
  await assert.rejects(store.text(odd), expected);
  await assert.rejects(store.list(), expected);
  // A failure that is not about a missing file is not taken for one.
  const loop = { kind: 'commit', id: 'e'.repeat(40) } as const;
  await symlink(join(output, 'commits', loop.id), join(output, 'commits', loop.id));
  await assert.rejects(store.hasReport(loop), { code: 'ELOOP' });
});

test('a report store whose commits folder is a link or a file is refused instead of read', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-store-folders-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const other = join(directory, 'other');
  await new LocalReportStore(other).save(report('a', '2026-01-01T00:00:00.000Z', 20));
  for (const [name, make] of [['link', (path: string) => symlink(join(other, 'commits'), path)],
    ['file', (path: string) => writeFile(path, 'not a folder')]] as const) {
    const store = join(directory, name);
    await mkdir(store);
    await make(join(store, 'commits'));
    const reader = new LocalReportStore(store);
    const message = new RegExp(`Expected a directory: ${join(store, 'commits')}`);
    await assert.rejects(reader.subjects(), message, name);
    await assert.rejects(reader.list(), message, name);
    await assert.rejects(checkStore(store), message, name);
    await assert.rejects(reader.save(report('b', '2026-01-02T00:00:00.000Z', 1)), message, name);
  }
  assert.equal((await new LocalReportStore(other).list()).length, 1, 'the store behind the link is untouched');
});

test('the export reader orders subjects by the summary and keeps their order when the summary cannot say', async t => {
  const output = await mkdtemp(join(tmpdir(), 'repometry-export-order-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const store = new LocalReportStore(output);
  const reports = [report('a', '2026-01-01T00:00:00.000Z', 1), report('b', '2026-03-01T00:00:00.000Z', 2), report('c', '2026-02-01T00:00:00.000Z', 3)];
  for (const item of reports) await store.save(item);
  const unlisted = { kind: 'commit', id: 'd'.repeat(40) } as const;
  const given = [unlisted, ...reports.map(item => item.subject)];
  const order = async () => (await store.exportReader().ordered(given)).map(subject => subject.id[0]).join('');
  // The summary lists the newest first; a subject it does not know goes last.
  assert.equal(await order(), 'bcad');
  assert.deepEqual(given.map(subject => subject.id[0]), ['d', 'a', 'b', 'c'], 'the given list is not reordered in place');
  const summary = join(output, 'summary.json');
  const text = await readFile(summary, 'utf8');
  for (const damaged of ['', '{"commits":[', 'null', '[]', '{"commits":{}}', '{"commits":[null,"b",{"sha":3}]}']) {
    await writeFile(summary, damaged);
    assert.equal(await order(), 'dabc', JSON.stringify(damaged));
  }
  await rm(summary);
  assert.equal(await order(), 'dabc', 'no summary');
  await mkdir(summary);
  assert.equal(await order(), 'dabc', 'a summary that is a folder');
  await rm(summary, { recursive: true });
  await symlink(join(output, 'elsewhere.json'), summary);
  await writeFile(join(output, 'elsewhere.json'), text);
  assert.equal(await order(), 'dabc', 'a summary that is a link is not followed');
});

test('store check names a report that is cut short, keeps its objects even when old, and a second repair does not change that', async t => {
  const output = await mkdtemp(join(tmpdir(), 'repometry-store-cut-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const store = new LocalReportStore(output);
  const [first, second] = [detailed('a', 20), detailed('b', 21)];
  await store.save(first);
  await store.save(second);
  const path = join(output, 'commits', first.subject.id, 'report.json');
  const text = await readFile(path, 'utf8');
  // The header line with the summary is whole; the body is cut in the middle of a string.
  await writeFile(path, text.slice(0, text.length - 40));
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  for (const id of await store.objects.ids()) await utimes(join(output, objectPath(id)), old, old);
  const before = [...await store.objects.ids()].sort();
  for (const repair of [undefined, {}, {}]) {
    const result = await checkStore(output, repair);
    assert.deepEqual(result.problems.map(({ subject, problem }) => [subject.id, problem]), [[first.subject.id, 'unreadable']]);
    assert.match(result.problems[0]!.message, /JSON/);
    assert.equal(result.summary, 'current');
    assert.equal(result.reports, 2);
    assert.deepEqual(repair && result.repaired, repair && { restored: 0, removed: 0, summary: false });
    assert.deepEqual([...await store.objects.ids()].sort(), before, 'a broken report keeps the objects it may still need');
  }
  assert.equal(await store.text(second.subject) !== '', true);
  await writeFile(path, text);
  assert.deepEqual((await checkStore(output)).problems, []);
});

test('store check lists a report whose header cannot be read, checks the others, and leaves the summary unchecked', async t => {
  const output = await mkdtemp(join(tmpdir(), 'repometry-store-header-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const store = new LocalReportStore(output);
  const [first, second] = [detailed('a', 20), detailed('b', 21)];
  await store.save(first);
  await store.save(second);
  const path = join(output, 'commits', first.subject.id, 'report.json');
  const text = await readFile(path, 'utf8');
  // An empty file, and a file cut inside its first line: the summary header itself is gone.
  for (const damaged of ['', text.slice(0, 30)]) {
    await writeFile(path, damaged);
    for (const repair of [undefined, {}]) {
      const result = await checkStore(output, repair);
      assert.deepEqual(result.problems.map(({ subject, problem }) => [subject.id, problem]), [[first.subject.id, 'unreadable']]);
      // Without that header there is no summary to compare summary.json with.
      assert.equal(result.summary, 'unchecked');
      assert.equal(result.reports, 2);
      assert.deepEqual(repair && result.repaired, repair && { restored: 0, removed: 0, summary: false });
    }
  }
  await writeFile(path, text);
  assert.deepEqual(await checkStore(output), { ...await checkStore(output), summary: 'current', problems: [] });
});

test('a damaged summary.json is named when a save meets it, and store check --repair rebuilds it', async t => {
  const output = await mkdtemp(join(tmpdir(), 'repometry-store-summary-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const store = new LocalReportStore(output);
  await store.save(detailed('a', 20));
  const path = join(output, 'summary.json');
  const whole = await readFile(path, 'utf8');
  await writeFile(path, '{"commits":[');
  await assert.rejects(store.save(detailed('b', 21)), /Existing summary\.json is not a Repometry summary/);
  assert.equal((await checkStore(output)).summary, 'stale');
  const repaired = await checkStore(output, {});
  assert.deepEqual([repaired.summary, repaired.repaired?.summary, repaired.problems], ['current', true, []]);
  assert.equal(JSON.parse(await readFile(path, 'utf8')).commits.length, 2);
  assert.notEqual(await readFile(path, 'utf8'), whole);
  assert.equal((await checkStore(output)).summary, 'current');
});

test('store check lists a report folder that holds no report as unreadable and still checks the others', async t => {
  const output = await mkdtemp(join(tmpdir(), 'repometry-store-empty-folder-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const store = new LocalReportStore(output);
  await store.save(detailed('a', 20));
  const empty = { kind: 'commit', id: 'b'.repeat(40) } as const;
  await mkdir(join(output, 'commits', empty.id));
  const result = await checkStore(output);
  assert.equal(result.reports, 2);
  assert.deepEqual(result.problems.map(({ subject, problem }) => [subject.id, problem]), [[empty.id, 'unreadable']]);
  assert.match(result.problems[0]!.message, /ENOENT.*report\.json/);
});

test('store check does not restore an object from a copy that holds other content or fails, and does not hide the failure', { timeout: 30_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-store-copy-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const output = join(directory, 'store');
  const store = new LocalReportStore(output);
  const original = detailed('a', 20);
  await store.save(original);
  const stored = JSON.parse(await readFile(join(output, 'commits', original.subject.id, 'report.json'), 'utf8'));
  const missing = join(output, objectPath(stored.profile));
  const bytes = await readFile(missing);
  await rm(missing);
  const other = new LocalReportStore(join(directory, 'other'));
  await other.save(detailed('a', 99));
  const wrong = { async read(ids: readonly string[]) { return ids.map(() => ({ not: 'the profile' })); } };
  const refused = await checkStore(output, { from: wrong });
  assert.equal(refused.repaired?.restored, 0);
  assert.deepEqual(refused.problems.map(({ problem, objects }) => [problem, objects]), [['missing-objects', [stored.profile]]]);
  await assert.rejects(lstat(missing), { code: 'ENOENT' });
  const failing = { async read(): Promise<never> { throw new Error('Copy unavailable'); } };
  await assert.rejects(checkStore(output, { from: failing }), /Copy unavailable/);
  await assert.rejects(lstat(missing), { code: 'ENOENT' });
  // A copy that does hold the object puts back exactly the bytes it had.
  const copy = join(directory, 'copy');
  await new LocalReportStore(copy).save(original);
  assert.equal((await checkStore(output, { from: new LocalReportStore(copy).objects.source() })).repaired?.restored, 1);
  assert.deepEqual(await readFile(missing), bytes);
});

test('store check refuses a path that is no store, naming it, and a path it cannot read at all', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-store-path-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'file');
  await writeFile(file, 'x');
  await assert.rejects(checkStore(join(file, 'inside')), new RegExp(`No report store at ${join(file, 'inside')}\\. Run repometry analyze first\\.`));
  const loop = join(directory, 'loop');
  await symlink(loop, loop);
  await assert.rejects(checkStore(loop), { code: 'ELOOP' });
});
