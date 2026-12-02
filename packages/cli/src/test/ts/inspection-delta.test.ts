import { decodeViewerSummary } from '../../main/ts/report/json/wire/viewer-summary.js';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { definitions } from '@repometry/core/internal/model/measurement.js';
import type { Finding } from '@repometry/core/internal/model/finding.js';
import type { RepositorySummary } from '../../main/ts/report/json/wire/summary-model.js';
import type { Report } from '../../main/ts/report/json/validation/report.js';
import { reportSchema } from '../../main/ts/report/json/validation/report.js';
import { inspectionAsset } from '../../main/ts/report/json/projections/inspection-details.js';
import { packJson, unpackJson } from '../../main/ts/report/json/wire/compact-json.js';
import { inspectionDecoder, inspectionDeltaSchema, inspectionFile } from '../../main/ts/report/json/wire/inspection-delta.js';
import { InspectionPaths, inspectionPathIndex } from '../../main/ts/report/json/wire/inspection-path-index.js';
import { writeInspectionFiles } from '../../main/ts/report/html/site/inspection-assets.js';
import { exportSite, siteFiles } from '../../main/ts/report/html/site/export-site.js';
import { exportManifest } from '../../main/ts/report/html/site/export-destination.js';
import { serveSite } from '../../main/ts/report/html/site/local-server.js';
import { serveExportedSite } from '../../main/ts/report/html/site/exported-server.js';
import { LocalReportStore } from '../../main/ts/report/json/store/local-store.js';

const issue = (message: string, path?: string): Finding => ({
  tool: 'fixture', rule: 'sample', category: 'structure', level: 'low', message,
  ...(path === undefined ? {} : { path, line: 1, endLine: 1 }),
});
const stablePaths = Array.from({ length: 25 }, (_, index) => `stable/file-${index}.js`);
const options = { components: [{ name: 'Moved', pathGlobs: ['moved/**'] }] };
function fixture(index: number, paths: readonly string[], findings: readonly Finding[] = []): Report {
  const generatedAt = new Date(Date.UTC(2026, 0, index)).toISOString();
  return { schema: reportSchema, subject: { kind: 'commit', id: String(index).repeat(40) }, generatedAt, committedAt: generatedAt,
    appliedConfig: { profile: index === 1 ? 'previous' : 'current' },
    definitions: { [definitions.lines]: 'Physical lines', [definitions.complexity]: 'Cyclomatic complexity' },
    status: 'complete', scope: { files: paths.length, parsed: paths.length }, diagnostics: [], findings,
    measurements: [...stablePaths, ...paths].flatMap(path => [
      { definition: definitions.lines, target: 'file', path, value: 10 },
      { definition: definitions.complexity, target: 'function', path, line: 1, name: 'first', value: 5 },
      { definition: definitions.complexity, target: 'function', path, line: 3, name: 'second', value: 3 },
    ]),
  };
}

const first = fixture(1, ['before/removed.js', 'before/renamed.js', 'src/keep.js']);
const second = fixture(2, ['moved/renamed.js', 'src/keep.js'], [
  issue('First', 'src/keep.js'), issue('Fileless'), { ...issue('Moved', 'moved/renamed.js'), related: [{ path: 'related.js', line: 1, endLine: 2 }] },
  issue('Again', 'src/keep.js'),
]);
const third = fixture(3, ['moved/renamed.js', 'src/keep.js'], [issue('x'.repeat(24_000), 'moved/renamed.js')]);
const older = { ...fixture(4, ['earliest.js'], [issue('z'.repeat(64_000), 'earliest.js')]), committedAt: '2025-01-01T00:00:00Z' };

const expanded = (asset: unknown) => unpackJson(packJson(asset));

async function inspectionFiles(assets: readonly ReturnType<typeof inspectionAsset>[]) {
  const files = new Map<string, Buffer>();
  const references = await writeInspectionFiles(inspectionPathIndex(assets), assets, (name, bytes) => {
    files.set(name, bytes);
  });
  return { files, references };
}

test('exported details round-trip keyframes, additions, removals, renames and reordered findings', async () => {
  const files = await siteFiles([third, older, first, second], options);
  assert.deepEqual(await siteFiles([older, first, second, third], options), files);
  const summary = decodeViewerSummary(JSON.parse(files.get('summary.json')!.toString())) as RepositorySummary;
  const paths = new Map<string, string>(summary.commits.map(row => [row.sha, row.detail!]));
  const read = (report: Report) => unpackJson(JSON.parse(files.get(paths.get(report.subject.id)!)!.toString())) as {
    schema: string; index: string; chain?: string[]; drop?: string[];
  };
  assert.equal(read(first).schema, inspectionDeltaSchema);
  assert.deepEqual(read(first).chain, [paths.get(third.subject.id), paths.get(second.subject.id)]);
  assert.deepEqual(read(second).chain, [paths.get(third.subject.id)]);
  assert.ok(read(first).drop?.length);
  assert.equal(read(third).chain, undefined);
  assert.equal(read(older).chain, undefined);
  const index = read(second).index;
  assert.equal(read(first).index, index);
  assert.equal(read(third).index, index);
  assert.match(index, /^details\/paths-[a-f0-9]{64}\.txt$/);
  assert.match(files.get(index)!.toString(), /moved\/renamed\.js\n/);
  assert.doesNotMatch(files.get(paths.get(second.subject.id)!)!.toString(), /moved\/renamed\.js|related\.js/);

  const requests: string[] = [];
  const decode = inspectionDecoder(async name => {
    requests.push(name);
    return files.get(name)?.toString();
  });
  for (const report of [first, third, second, older]) {
    assert.deepEqual(await decode(paths.get(report.subject.id)!), expanded(inspectionAsset(report, options)));
  }
  const bundles = [...files.keys()].filter(name => name.startsWith('details/sections-'));
  assert.ok(bundles.length < 4);
  assert.equal(requests.length, 5 + bundles.length);
  assert.equal(new Set(requests).size, requests.length);
  assert.equal(requests.filter(name => name === index).length, 1);
  const frameLength = files.get(paths.get(third.subject.id)!)!.length;
  assert.ok(files.get(paths.get(first.subject.id)!)!.length + files.get(paths.get(second.subject.id)!)!.length <= frameLength);
});

test('a cold read requests the entire chain and index together and the writer caps chains at 16 links', async () => {
  const paths = Array.from({ length: 500 }, (_, index) => `large/file-${index}.js`);
  const assets = Array.from({ length: 18 }, (_, index) => inspectionAsset({
    ...fixture(index + 1, paths),
    subject: { kind: 'commit', id: index.toString(16).padStart(40, '0') },
  }));
  const { files, references } = await inspectionFiles(assets);
  const details = assets.map(asset => references.get(asset.sha)!);
  const read = (name: string) => unpackJson(JSON.parse(files.get(name)!.toString())) as { index: string; chain?: string[] };
  const deepest = details[16]!;
  const { index, chain } = read(deepest);
  assert.deepEqual(chain, details.slice(0, 16));
  assert.equal(read(details[17]!).chain, undefined);

  const requests: string[] = [];
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const decode = inspectionDecoder(async name => {
    requests.push(name);
    if (name !== deepest) await held;
    return files.get(name)?.toString();
  });
  const result = decode(deepest);
  await new Promise<void>(resolve => setImmediate(resolve));
  const started = [...requests];
  release();
  assert.deepEqual(await result, expanded(assets[16]));
  assert.equal(started.length, 18);
  assert.deepEqual(new Set(started), new Set([...details.slice(0, 17), index]));
});

test('path positions survive special characters and a file which became a directory', () => {
  const old = inspectionAsset(fixture(1, ['same', './literal.js', 'tests/with\tname.js']));
  const next = inspectionAsset(fixture(2, ['same/new.js', 'tests/slash\\line\nname.js']));
  const text = inspectionPathIndex([next, old]);
  assert.equal(inspectionPathIndex([old, next]), text);
  const index = new InspectionPaths(text);
  assert.notEqual(index.id('same'), index.id('same', true));
  assert.equal(index.path(index.id('same', true), true), 'same');
  for (const path of ['same/new.js', './literal.js', 'tests/with\tname.js', 'tests/slash\\line\nname.js']) {
    assert.equal(index.path(index.id(path)), path);
  }
  assert.match(text, /\.\/tests\n\t/);
});

test('a damaged change chain rejects invalid routes, cycles, ancestry and indexes', async () => {
  const { files, references: paths } = await inspectionFiles([inspectionAsset(first), inspectionAsset(second)]);
  const parent = paths.get(first.subject.id)!;
  const address = paths.get(second.subject.id)!;
  const value = unpackJson(JSON.parse(files.get(address)!.toString())) as {
    index: string; set: Record<string, unknown>; drop: string[];
  };
  const requests: string[] = [];
  const decode = (chain: string[], overrides: Record<string, string> = {}) => inspectionDecoder(async name => {
    requests.push(name);
    if (name === address) return inspectionFile(second.subject.id, value.index, value.set, { chain, drop: value.drop });
    return overrides[name] ?? files.get(name)?.toString();
  })(address);
  await assert.rejects(decode(['../outside.json']), /Invalid inspection change/);
  assert.deepEqual(requests, [address]);
  await assert.rejects(decode([address]), /Circular inspection changes/);
  const extraSha = 'f'.repeat(40);
  const extra = `details/${extraSha}-${'c'.repeat(64)}.json`;
  await assert.rejects(decode([parent, extra], { [extra]: inspectionFile(extraSha, value.index, {}) }),
    /Inconsistent inspection change chain/);
  const otherIndex = `details/paths-${'b'.repeat(64)}.txt`;
  await assert.rejects(decode([parent], { [parent]: inspectionFile(first.subject.id, otherIndex, {}) }),
    /Inspection index changed within a chain/);
});

test('export reads one report at a time and aborts a changing store before installing files', async t => {
  const root = await mkdtemp(join(tmpdir(), 'inspection-stream-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const destination = join(root, 'html');
  const store = new LocalReportStore(join(root, 'store'));
  await store.save(first);
  await store.save(second);
  const html = await siteFiles([first, second], options);
  const reads: string[] = [];
  let reading = false;
  const reader = {
    subjects: () => store.subjects(),
    async read(subject: Report['subject']) {
      assert.equal(reading, false);
      reading = true;
      reads.push(subject.id);
      const report = await store.read(subject);
      reading = false;
      return report;
    },
    async list(): Promise<Report[]> { throw new Error('Should not load every report'); },
  };
  await exportSite(reader, destination, options);
  for (const [name, contents] of html) assert.deepEqual(await readFile(join(destination, name)), contents);
  assert.deepEqual(reads.slice(0, 2).sort(), [first.subject.id, second.subject.id]);
  assert.deepEqual(reads.slice(2), [second.subject.id, first.subject.id]);
  await assert.rejects(exportSite({ ...reader, async read(subject) {
    const report = await reader.read(subject);
    return reads.length === 8 ? { ...report, committedAt: '2025-01-01T00:00:00Z' } : report;
  } }, destination, options), /Inspection changed during export/);
  assert.ok((await readdir(destination)).every(name => !name.startsWith('.export-')));
  assert.deepEqual(await readFile(join(destination, 'summary.json')), html.get('summary.json'));
});

test('a parallel local export preserves the manifest and detail bytes across worker boundaries', async t => {
  const root = await mkdtemp(join(tmpdir(), 'inspection-parallel-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new LocalReportStore(join(root, 'store'));
  const reports = Array.from({ length: 101 }, (_, index): Report => ({
    ...fixture(index + 1, [index % 2 ? 'moved/new.js' : 'src/old.js']),
    subject: { kind: 'commit', id: index.toString(16).padStart(40, '0') },
  }));
  for (const report of reports) await store.save(report, { deferSummary: true });
  const settings = { ...options, parallel: true, languages: {
    catalog: [{ id: 'alternate', label: 'Alternate' }],
    id: (path: string) => path.startsWith('moved/') ? 'alternate' : 'javascript',
    syntax: (id: string) => id === 'alternate' ? { lineComments: ['#'] } : undefined,
  } };
  const expected = await siteFiles(reports, settings);
  const destination = join(root, 'html');
  await exportSite(store, destination, settings);
  assert.deepEqual(await readFile(join(destination, 'export-files.json')), exportManifest(expected.keys()));
  for (const [name, bytes] of expected) assert.deepEqual(await readFile(join(destination, name)), bytes, name);

  await assert.rejects(exportSite(store, destination, { ...settings, async readCommitMetadata() {
    await store.save({ ...reports[0]!, generatedAt: '2026-05-01T00:00:00Z' }, { deferSummary: true });
    return new Map();
  } }), /Inspection changed during export/);
  assert.ok((await readdir(destination)).every(name => !name.startsWith('.export-')));
  assert.deepEqual(await readFile(join(destination, 'summary.json')), expected.get('summary.json'));
});

test('local keyframes and exported source authorization use the same decoder', async t => {
  const root = await mkdtemp(join(tmpdir(), 'inspection-delta-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new LocalReportStore(join(root, 'store'));
  await store.save(first);
  await store.save(second);
  const directory = join(root, 'html');
  await exportSite(store, directory, { ...options, sources: { provider: 'local', url: './sources/{revision}/{path}' } });
  let reads = 0;
  const access = { async read() { reads++; return Buffer.from('source'); } };
  const local = await serveSite(store, 0, options);
  t.after(local.close);
  const exported = await serveExportedSite(directory, 0, access);
  t.after(exported.close);
  for (const server of [local, exported]) {
    const read = (name: string) => fetch(new URL(name, server.url));
    const summary = decodeViewerSummary(await (await read('summary.json')).json()) as RepositorySummary;
    const detail = summary.commits.find(row => row.sha === second.subject.id)!.detail!;
    const decode = inspectionDecoder(async name => {
      const reply = await read(name);
      return reply.ok ? reply.text() : undefined;
    });
    assert.deepEqual(await decode(detail), expanded(inspectionAsset(second, options)));
    if (server === exported) {
      const { index } = unpackJson(await (await read(detail)).json()) as { index: string };
      assert.equal((await read(index)).headers.get('content-type'), 'text/plain; charset=utf-8');
      assert.equal((await read(`sources/${second.subject.id}/moved/renamed.js`)).status, 200);
      assert.equal((await read(`sources/${second.subject.id}/before/removed.js`)).status, 404);
      assert.equal((await read(`sources/${first.subject.id}/before/removed.js`)).status, 200);
      assert.equal((await read(`sources/${first.subject.id}/moved/renamed.js`)).status, 404);
      assert.equal(reads, 2);
    }
  }
});

test('directory aggregates come from file rows and empty directories retain their own values', async () => {
  const available = fixture(1, ['src/measured.js']);
  const asset = inspectionAsset({ ...available, appliedConfig: { source: { excludedPaths: ['vendor/**'] } },
    diagnostics: [{ operation: 'structure/size', state: 'failed', path: 'src/unmeasured.js', message: 'Unavailable' }] });
  const { metrics } = asset.inspection;
  const empty = {
    path: 'empty', lines: null, functions: null, complexity: null, lineCoverage: null,
    diagnosticCount: 0, files: 0, sizeMeasuredFiles: 0, coverageMeasuredFiles: 0,
  };
  const withEmpty = { ...asset, inspection: { ...asset.inspection, metrics: { ...metrics, directories: [
    ...metrics.directories, empty,
  ].sort((left, right) => left.path < right.path ? -1 : 1) } } };
  const { files, references } = await inspectionFiles([withEmpty]);
  const address = references.get(asset.sha)!;
  const wire = unpackJson(JSON.parse(files.get(address)!.toString())) as { set: Record<string, { d?: unknown }> };
  const overrides = Object.values(wire.set).filter(row => row?.d !== undefined);
  assert.equal(overrides.length, 1);
  const actual = await inspectionDecoder(async name => files.get(name)?.toString())(address);
  assert.deepEqual(actual, expanded(withEmpty));
  const source = actual.inspection.metrics.directories.find(dir => dir.path === 'src')!;
  assert.equal(source.files, 2);
  assert.equal(source.sizeMeasuredFiles, 1);
  assert.equal(source.diagnosticCount, 1);
  assert.equal(actual.inspection.metrics.directories.some(dir => dir.path === 'vendor'), false);
});

test('a change updates and removes coverage fields independently of the rest of a path record', async () => {
  const measured = inspectionAsset(fixture(1, ['src/keep.js', 'src/drop.js']));
  const one = { ...measured, inspection: { ...measured.inspection, lineCoverage: {
    'src/keep.js': { covered: [[1, 2]], uncovered: [[3, 3]], partial: [[2, 2]], hits: [[1, 1, 3], [2, 2, 2], [3, 3, 0]],
      functionCalls: [[1, 3]], functionBodies: [[1, 3]] },
    'src/drop.js': { covered: [[1, 1]], uncovered: [[4, 4]], hits: [[1, 1, 2]] },
  } } } as const;
  const two = { ...one, sha: '2'.repeat(40), inspection: { ...one.inspection, lineCoverage: {
    'src/keep.js': { ...one.inspection.lineCoverage['src/keep.js'], hits: [[1, 1, 8], [2, 2, 2], [3, 3, 0]] },
  } } } as const;
  const { files, references } = await inspectionFiles([one, two]);
  const read = (sha: string) => unpackJson(JSON.parse(files.get(references.get(sha)!)!.toString())) as {
    set: Record<string, { c?: unknown }>; chain?: string[];
  };
  const pathIndex = new InspectionPaths(inspectionPathIndex([one, two]));
  const keep = pathIndex.id('src/keep.js');
  const drop = pathIndex.id('src/drop.js');
  const frame = read(one.sha).set;
  assert.deepEqual(frame[keep]?.c, {
    partial: [[2, 2]], hits: [[1, 1, 3], [2, 2, 2], [3, 3, 0]], functionCalls: [[1, 3]], functionBodies: [[1, 3]],
  });
  assert.deepEqual(frame[drop]?.c, one.inspection.lineCoverage['src/drop.js']);
  const change = read(two.sha);
  assert.deepEqual(change.chain, [references.get(one.sha)]);
  assert.deepEqual(Object.keys(change.set[keep] ?? {}), ['c']);
  assert.deepEqual(change.set[drop], { c: null });
  const decode = inspectionDecoder(async name => files.get(name)?.toString());
  assert.deepEqual(await decode(references.get(one.sha)!), expanded(one));
  assert.deepEqual(await decode(references.get(two.sha)!), expanded(two));
});

test('large exports share repeated strings once and keep the rewritten inspection chains readable', async t => {
  const count = 36;
  const message = 'Finding text repeated across full frames. '.repeat(1000);
  const reports = Array.from({ length: count }, (_, index) => {
    const report = fixture(index + 1, ['src/source.js'], [issue(message, 'src/source.js')]);
    return { ...report, subject: { kind: 'commit', id: index.toString(16).padStart(40, '0') } } as const;
  });
  const dir = await mkdtemp(join(tmpdir(), 'repometry-shared-detail-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await exportSite({ list: async () => reports, read: async subject => reports.find(report => report.subject.id === subject.id)! }, dir);
  const files = await siteFiles(reports);
  const tables = [...files.keys()].filter(name => /^details\/strings-/.test(name));
  assert.equal(tables.length, 1);
  const table = tables[0]!;
  assert.deepEqual(await readFile(join(dir, table)), files.get(table));
  const server = await serveExportedSite(dir, 0);
  t.after(server.close);
  const read = async (path: string) => {
    const response = await fetch(new URL(path, server.url));
    assert.equal(response.status, 200);
    return response.text();
  };
  const summary = decodeViewerSummary(JSON.parse(await read('summary.json'))) as RepositorySummary;
  const report = reports[0]!;
  const newest = summary.commits[0]!.detail!;
  const oldest = summary.commits.find(row => row.sha === report.subject.id)!.detail!;
  const fetched: string[] = [];
  const decode = inspectionDecoder(async path => {
    fetched.push(path);
    return read(path);
  });
  const detail = files.get(oldest)!.toString();
  assert.ok(detail.includes(table));
  assert.ok(!detail.includes(message));
  assert.deepEqual(await decode(oldest), expanded(inspectionAsset(report)));
  assert.deepEqual(await decode(newest), expanded(inspectionAsset(reports.at(-1)!)));
  assert.equal(fetched.filter(path => path === table).length, 1);
  assert.equal(new Set(fetched).size, fetched.length);
});
