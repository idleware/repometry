import { siteFiles } from './helpers/site-files.js';
import { decodeViewerSummary } from '@repometry/report/internal/json/wire/viewer-summary.js';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { gunzipSync, gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { definitions } from '@repometry/core/internal/model/measurement.js';
import type { Finding } from '@repometry/core/internal/model/finding.js';
import type { RepositorySummary } from '@repometry/report/internal/json/wire/summary-model.js';
import type { Report } from '@repometry/report/internal/json/validation/report.js';
import { reportSchema } from '@repometry/report/internal/json/validation/report.js';
import { inspectionAsset } from '@repometry/report/internal/json/projections/inspection-details.js';
import { packJson, unpackJson } from '@repometry/report/internal/json/wire/compact-json.js';
import { inspectionDecoder } from '@repometry/report/internal/json/wire/inspection-delta.js';
import { InspectionPaths, inspectionPathIndex } from '@repometry/report/internal/json/wire/inspection-path-index.js';
import { writePages } from '@repometry/report/internal/html/site/inspection-pages.js';
import type { InspectionDraft } from '@repometry/report/internal/html/site/inspection-assets.js';
import { inspectionFile, localInspectionFile, writeInspectionFiles } from './helpers/legacy-inspection-files.js';
import { exportSite } from '@repometry/report/internal/html/site/export-site.js';
import { exportManifest } from '@repometry/report/internal/html/site/export-destination.js';
import { serveSite } from '@repometry/report/internal/html/site/local-server.js';
import { serveExportedSite } from '@repometry/report/internal/html/site/exported-server.js';
import { LocalReportStore } from '@repometry/report/internal/json/store/local-store.js';

const issue = (message: string, path?: string): Finding => ({
  tool: 'fixture', rule: 'sample', category: 'structure', level: 'low', message,
  ...(path === undefined ? {} : { path, line: 1, endLine: 1 }),
});
const stablePaths = Array.from({ length: 25 }, (_, index) => `stable/file-${index}.js`);
const options = { components: [{ name: 'Moved', pathGlobs: ['moved/**'] }] };
const diagnostic = (operation: string, path?: string): Report['diagnostics'][number] => ({
  operation, state: 'partial', message: `${operation} skipped`, ...(path === undefined ? {} : { path }),
});
function fixture(index: number, paths: readonly string[], findings: readonly Finding[] = [],
  diagnostics: Report['diagnostics'] = []): Report {
  const generatedAt = new Date(Date.UTC(2026, 0, index)).toISOString();
  return { schema: reportSchema, subject: { kind: 'commit', id: String(index).repeat(40) }, generatedAt, committedAt: generatedAt,
    appliedConfig: { profile: index === 1 ? 'previous' : 'current' },
    definitions: { [definitions.lines]: 'Physical lines', [definitions.complexity]: 'Cyclomatic complexity' },
    status: 'complete', scope: { files: paths.length, parsed: paths.length }, diagnostics, findings,
    measurements: [...stablePaths, ...paths].flatMap(path => [
      { definition: definitions.lines, target: 'file', path, value: 10 },
      { definition: definitions.complexity, target: 'function', path, line: 1, name: 'first', value: 5 },
      { definition: definitions.complexity, target: 'function', path, line: 3, name: 'second', value: 3 },
    ]),
  };
}

const first = fixture(1, ['before/removed.js', 'before/renamed.js', 'src/keep.js'], [], [
  diagnostic('parse', 'before/removed.js'), diagnostic('parse', 'src/keep.js'), diagnostic('size', 'before/removed.js'),
]);
const second = fixture(2, ['moved/renamed.js', 'src/keep.js'], [
  issue('First', 'src/keep.js'), issue('Fileless'), { ...issue('Moved', 'moved/renamed.js'), related: [{ path: 'related.js', line: 1, endLine: 2 }] },
  issue('Again', 'src/keep.js'),
], [
  diagnostic('claims', 'src/keep.js'), diagnostic('parse', 'moved/renamed.js'), diagnostic('parse', 'src/keep.js'),
  diagnostic('size', 'src/keep.js'), diagnostic('plugins'),
]);
const third = fixture(3, ['moved/renamed.js', 'src/keep.js'], [issue('x'.repeat(24_000), 'moved/renamed.js')],
  [diagnostic('plugins'), diagnostic('parse', 'moved/renamed.js')]);
const older = { ...fixture(4, ['earliest.js'], [issue('z'.repeat(64_000), 'earliest.js')]), committedAt: '2025-01-01T00:00:00Z' };

const expanded = (asset: unknown) => unpackJson(packJson(asset));

async function inspectionFiles(assets: readonly ReturnType<typeof inspectionAsset>[]) {
  const files = new Map<string, Buffer>();
  const references = await writeInspectionFiles(inspectionPathIndex(assets), assets, (name, bytes) => {
    files.set(name, bytes);
  });
  return { files, references };
}

/** A detail file with its keyframe parts merged into `set`, as the decoder sees it before applying changes. */
function readWire<Row>(files: ReadonlyMap<string, Buffer>, name: string) {
  const wire = unpackJson(JSON.parse(files.get(name)!.toString())) as {
    set: Record<string, Row>; parts?: string[]; chain?: string[]; drop?: string[];
  };
  const rows = (wire.parts ?? []).map(part => (unpackJson(JSON.parse(files.get(part)!.toString())) as { rows: Record<string, Row> }).rows);
  return { ...wire, set: Object.assign({}, wire.set, ...rows) as Record<string, Row> };
}

test('exported details round-trip keyframes, additions, removals, renames and reordered findings', async () => {
  const files = await siteFiles([third, older, first, second], options);
  assert.deepEqual(await siteFiles([older, first, second, third], options), files);
  const summary = decodeViewerSummary(JSON.parse(files.get('summary.json')!.toString())) as RepositorySummary;
  const paths = new Map<string, string>(summary.commits.map(row => [row.sha, row.detail!]));
  const read = (report: Report) => JSON.parse(files.get(paths.get(report.subject.id)!)!.toString()) as {
    schema: string; index: string; pages: [string, number][];
  };
  const index = read(second).index;
  const frameParts = new Set<string>();
  for (const report of [first, second, third, older]) {
    const header = read(report);
    assert.equal(header.schema, 'urn:repometry:schema:viewer-inspection:7');
    assert.equal(header.index, index);
    for (const [id] of header.pages) frameParts.add('details/page-' + id + '.gz');
  }
  assert.match(index, /^details\/paths-[a-f0-9]{64}\.gz$/);
  assert.match(gunzipSync(files.get(index)!).toString(), /moved\/renamed\.js\n/);
  assert.doesNotMatch(files.get(paths.get(second.subject.id)!)!.toString(), /moved\/renamed\.js|related\.js/);

  const requests: string[] = [];
  const decode = inspectionDecoder(async name => {
    requests.push(name);
    return files.get(name)?.toString();
  }, async name => { requests.push(name); return files.get(name); });
  for (const report of [first, third, second, older]) {
    assert.deepEqual(await decode(paths.get(report.subject.id)!), expanded(inspectionAsset(report, options)));
  }
  const bundles = [...files.keys()].filter(name => name.startsWith('details/sections-'));
  assert.ok(bundles.length < 4);
  assert.equal(requests.length, 5 + bundles.length + frameParts.size);
  assert.equal(new Set(requests).size, requests.length);
  assert.equal(requests.filter(name => name === index).length, 1);

});

test('anchors every eight commits keep chains within 16 links, keyframes share parts and changes carry touched paths', async () => {
  const many = Array.from({ length: 600 }, (_, index) => `pkg/dir-${index % 20}/file-${index}.js`);
  // Commit k changes only path k, so a change against commit p touches exactly paths p and k.
  const assets = Array.from({ length: 130 }, (_, commit) => inspectionAsset({
    ...fixture(commit + 1, many, many.map((path, index) => issue(index === commit ? `Changed in ${commit}` : 'Unchanged', path)), [
      ...many.slice(0, 5).map(path => diagnostic('claims', path)),
      ...many.map((path, index) => diagnostic(index === commit ? `parse ${commit}` : 'parse', path)),
      diagnostic('plugins'),
    ]),
    subject: { kind: 'commit', id: commit.toString(16).padStart(40, '0') },
  }, options));
  const index = inspectionPathIndex(assets);
  const ids = new InspectionPaths(index);
  const files = new Map<string, Buffer>();
  const writes: string[] = [];
  const references = await writeInspectionFiles(index, assets, (name, bytes) => {
    writes.push(name);
    files.set(name, bytes);
  });
  assert.equal(new Set(writes).size, writes.length);
  const details = assets.map(asset => references.get(asset.sha)!);
  const wire = (commit: number) => unpackJson(JSON.parse(files.get(details[commit]!)!.toString())) as {
    index: string; set: Record<string, unknown>; parts?: string[]; chain?: string[];
  };
  /** The keyframe and every anchor up to the given one. */
  const anchorsTo = (last: number) => Array.from({ length: last / 8 + 1 }, (_, step) => details[8 * step]!);
  for (let commit = 1; commit < 128; commit++) {
    const change = wire(commit);
    const parent = commit % 8 === 0 ? commit - 8 : commit - commit % 8;
    assert.deepEqual(change.chain, anchorsTo(parent), String(commit));
    assert.ok(change.chain!.length <= 16);
    const touched = Object.keys(change.set).filter(key => /^-?\d+$/.test(key)).sort();
    assert.deepEqual(touched, [String(ids.id(many[parent]!)), String(ids.id(many[commit]!))].sort(), String(commit));
    const bytes = files.get(details[commit]!)!.length - Buffer.byteLength(JSON.stringify(change.chain));
    assert.ok(bytes < 1_024, String(bytes));
  }
  // The anchor at 128 would leave its followers 17 links, so it is a keyframe; it shares every part it did not change.
  const frame = wire(0);
  const next = wire(128);
  assert.equal(next.chain, undefined);
  assert.deepEqual(wire(129).chain, [details[128]]);
  assert.ok(frame.parts && next.parts && frame.parts.length >= 4 && frame.parts.length <= 48);
  assert.equal(next.parts.length, frame.parts.length);
  assert.ok(next.parts.filter(part => !frame.parts!.includes(part)).length <= 2);

  const deepest = details[127]!;
  const { chain } = wire(127);
  assert.equal(chain!.length, 16);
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
  assert.deepEqual(await result, expanded(assets[127]));
  assert.deepEqual(new Set(started), new Set([deepest, ...chain!, frame.index]));
  assert.equal(started.length, 18);
  const fresh = inspectionDecoder(async name => files.get(name)?.toString());
  for (const commit of [0, 1, 7, 8, 9, 16, 63, 64, 120, 121, 128, 129]) {
    assert.deepEqual(await fresh(details[commit]!), expanded(assets[commit]), String(commit));
  }
});

test('a change outgrowing its keyframe starts a new keyframe', async () => {
  const paths = Array.from({ length: 50 }, (_, index) => `small/file-${index}.js`);
  const assets = [1, 2, 3].map(commit => inspectionAsset({
    ...fixture(commit, paths, commit === 2 ? paths.map(path => issue(path + 'z'.repeat(2_000), path)) : []),
    subject: { kind: 'commit', id: commit.toString(16).padStart(40, '0') },
  }));
  const { files, references } = await inspectionFiles(assets);
  const chain = (asset: typeof assets[number]) =>
    (unpackJson(JSON.parse(files.get(references.get(asset.sha)!)!.toString())) as { chain?: string[] }).chain;
  assert.deepEqual(chain(assets[0]!), undefined);
  assert.deepEqual(chain(assets[1]!), undefined);
  assert.deepEqual(chain(assets[2]!), [references.get(assets[1]!.sha)]);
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
    }, async name => new Uint8Array(await (await read(name)).arrayBuffer()));
    assert.deepEqual(await decode(detail), expanded(inspectionAsset(second, options)));
    if (server === exported) {
      const { index } = unpackJson(await (await read(detail)).json()) as { index: string };
      assert.equal((await read(index)).headers.get('content-type'), 'application/octet-stream');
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
  const wire = readWire<{ d?: unknown }>(files, address);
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
  const read = (sha: string) => readWire<{ c?: unknown }>(files, references.get(sha)!);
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

test('exported pages retain repeated finding text and serve it through the local HTTP reader', async t => {
  const count = 36;
  const message = 'Finding text repeated across full frames. '.repeat(1000);
  const reports = Array.from({ length: count }, (_, index) => {
    const report = fixture(index + 1, ['src/source.js'], [{ ...issue(message, 'src/source.js'), line: index + 1, endLine: index + 1 }]);
    return { ...report, subject: { kind: 'commit', id: index.toString(16).padStart(40, '0') } } as const;
  });
  const dir = await mkdtemp(join(tmpdir(), 'repometry-shared-detail-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await exportSite({ list: async () => reports, read: async subject => reports.find(report => report.subject.id === subject.id)! }, dir);
  const files = await siteFiles(reports);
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
  }, async path => {
    fetched.push(path);
    const bytes = new Uint8Array(await (await fetch(new URL(path, server.url))).arrayBuffer());
    assert.deepEqual(Buffer.from(bytes), files.get(path));
    return bytes;
  });
  assert.ok(!files.get(oldest)!.includes(message));
  assert.deepEqual(await decode(oldest), expanded(inspectionAsset(report)));
  assert.deepEqual(await decode(newest), expanded(inspectionAsset(reports.at(-1)!)));
  assert.ok(fetched.some(path => path.endsWith('.gz')));
  assert.equal(new Set(fetched).size, fetched.length);
});

test('the reader follows diagnostic and finding runs and rejects a damaged run chain', async () => {
  const asset = inspectionAsset(second, options);
  const wire = unpackJson(JSON.parse(localInspectionFile(asset))) as { sha: string; index: string; set: Record<string, unknown> };
  const paths = new InspectionPaths(wire.index);
  const keep = String(paths.id('src/keep.js'));
  const renamed = String(paths.id('moved/renamed.js'));
  type Row = { g: unknown[]; go: unknown[][]; xo: unknown[][] };
  const decode = (damage: (set: Record<string, unknown>, row: (key: string) => Row) => void) => {
    const set = structuredClone(wire.set);
    damage(set, key => set[key] as Row);
    const text = inspectionFile(wire.sha, wire.index, set);
    return inspectionDecoder(async () => text)(`inspection/${wire.sha}-${'0'.repeat(64)}.json`);
  };
  assert.deepEqual(await decode(() => undefined), expanded(asset));
  assert.equal(wire.set.diagnostics, Number(keep));
  assert.deepEqual((wire.set[keep] as Row).go, [[1, Number(renamed)], [2, -1]]);
  assert.deepEqual((wire.set[keep] as Row).xo, [[1, -1], [1]]);
  await assert.rejects(decode(set => { set.diagnostics = Number(renamed); }), /Invalid inspection run/);
  await assert.rejects(decode((_, row) => { row(keep).go[1] = [2, Number(keep)]; }), /Invalid inspection run/);
  await assert.rejects(decode((_, row) => { row(keep).g.pop(); }), /Invalid inspection run range/);
  await assert.rejects(decode((_, row) => { row(renamed).go.push([1]); }), /Incomplete inspection run chain/);
  await assert.rejects(decode((_, row) => { row(keep).g.push(row(keep).g[0]); }), /Incomplete inspection run chain/);
  await assert.rejects(decode(set => { delete set.diagnostics; }), /Invalid inspection run reference/);
  await assert.rejects(decode(set => { set.findings = null; }), /Incomplete inspection run chain/);
});

test('version 4 details with whole diagnostic and finding sections still decode', async () => {
  const asset = inspectionAsset(second, options);
  const wire = unpackJson(JSON.parse(localInspectionFile(asset))) as { sha: string; index: string; set: Record<string, unknown> };
  const paths = new InspectionPaths(wire.index);
  const position = (path: string | undefined) => path === undefined ? -1 : paths.id(path);
  const set: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(wire.set)) {
    if (key === 'diagnostics') continue;
    if (!/^-?\d+$/.test(key)) set[key] = value;
    else {
      const { g: _g, go: _go, xo: _xo, ...row } = value as Record<string, unknown>;
      if (Object.keys(row).length) set[key] = row;
    }
  }
  set['inspection.diagnostics'] = asset.inspection.diagnostics.map(({ path, ...row }) => path === undefined ? row : { ...row, path: position(path) });
  const runs: [number, number][] = [];
  for (const { path } of asset.inspection.findings ?? []) {
    const last = runs.at(-1);
    if (last?.[0] === position(path)) last[1]++;
    else runs.push([position(path), 1]);
  }
  set.findings = runs;
  const text = JSON.stringify(packJson({ schema: 'urn:repometry:schema:viewer-inspection:4', sha: wire.sha, index: wire.index, set })) + '\n';
  assert.deepEqual(await inspectionDecoder(async () => text)(`inspection/${wire.sha}-${'0'.repeat(64)}.json`), expanded(asset));
});

test('compact pages reject damaged assets and retry the repaired export in the same session', async t => {
  const root = await mkdtemp(join(tmpdir(), 'repometry-page-repair-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new LocalReportStore(join(root, 'store'));
  for (const report of [first, second, third]) await store.save(report);
  const target = join(root, 'html');
  const repair = () => exportSite(store, target, options);
  await repair();
  const summary = await readFile(join(target, 'summary.json'));
  const { commits } = decodeViewerSummary(JSON.parse(summary.toString())) as RepositorySummary;
  const detail = commits[0]!.detail!;
  const header = JSON.parse(await readFile(join(target, detail), 'utf8'));
  const page = 'details/page-' + header.pages[0][0] + '.gz';
  const restored = inspectionAsset(third, options);
  const read = (name: string) => readFile(join(target, name));
  for (const [name, damage] of [[detail, Buffer.from(JSON.stringify({ ...header, pages: [] }))],
    [page, gzipSync('[]')], [page, Buffer.from([31, 139])], [header.index as string, undefined]] as const) {
    const decode = inspectionDecoder(async name => (await read(name)).toString(), read);
    if (damage) await writeFile(join(target, name), damage);
    else await rm(join(target, name));
    await assert.rejects(decode(detail));
    await repair();
    assert.deepEqual(await read('summary.json'), summary);
    assert.deepEqual(await decode(detail), expanded(restored));
  }
});

test('a prepared delta from another predecessor is rebuilt from the two actual snapshots', async () => {
  const assets = [first, second].map(report => inspectionAsset(report, options));
  const index = inspectionPathIndex(assets);
  const a = { sha: assets[0]!.sha, records: { '0': { m: { lines: 1 } } } };
  const b = { sha: assets[1]!.sha, records: { '0': { m: { lines: 2 } } } };
  async function encode(second: InspectionDraft) {
    const files = new Map<string, Buffer>();
    async function* drafts() { yield a; yield second; }
    await writePages(index, undefined, drafts(), (name, data) => { files.set(name, data); });
    return files;
  }
  assert.deepEqual(await encode({ ...b, changes: { base: 'c'.repeat(40), set: {}, drop: ['5'] } }), await encode(b));
});
