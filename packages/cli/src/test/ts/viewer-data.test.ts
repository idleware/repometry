import './helpers/viewer-dom.js';
import { siteFiles } from './helpers/site-files.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { definitions } from '@repometry/core/internal/model/measurement.js';
import { reportSchema } from '@repometry/report/internal/json/validation/report.js';
import type { Report } from '@repometry/report/internal/json/validation/report.js';
import { summarySchema } from '@repometry/report/internal/json/wire/summary-model.js';
import { summaryBlockSize } from '@repometry/report/internal/json/wire/viewer-summary.js';
import { loadViewerData, ViewerSummaryChanged } from '@repometry/report/internal/html/app/viewer-data.js';

const sha = (index: number) => index.toString(16).padStart(40, '0');
const quality = { complete: true };
const metric = (id: string) => ({ id, label: id, kind: 'number' });
const commit = (index: number, extra: object = {}) => ({ sha: sha(index), quality, ...extra });
const summaryOf = (fields: object) => ({ schema: summarySchema, commits: [], ...fields });

type Served = { name: string; cache: RequestCache | undefined };

/** Answers the viewer's fetches from `files` (a name maps to bytes or to a function of the call number), and records them. */
function serve(t: TestContext, files: Record<string, string | Uint8Array | ((call: number) => string | Uint8Array | undefined)>): Served[] {
  const served: Served[] = [];
  const counts = new Map<string, number>();
  t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    const name = input.replace(/^\.\//, '');
    served.push({ name, cache: init?.cache });
    const call = counts.get(name) ?? 0;
    counts.set(name, call + 1);
    const entry = files[name];
    const body = typeof entry === 'function' ? entry(call) : entry;
    return body === undefined ? new Response('', { status: 404 }) : new Response(body as BodyInit);
  });
  return served;
}

test('the summary becomes the history rows with each commit\'s quality, counts and context, and the branch is trimmed', async t => {
  const counts = { security: 3 };
  serve(t, { 'summary.json': JSON.stringify(summaryOf({ source: { branch: '  main ' }, metrics: [metric('lines')],
    commits: [commit(1, { counts, profileBoundary: 'changed' }), commit(2)] })) });
  const data = await loadViewerData(undefined);
  assert.deepEqual(data.reports.map(row => row.sha), [sha(1), sha(2)]);
  assert.equal(data.total, 2);
  assert.equal(data.branch, 'main');
  assert.deepEqual(data.metrics?.map(item => item.id), ['lines']);
  assert.deepEqual(data.quality[sha(1)], quality);
  assert.deepEqual(data.counts[sha(1)], counts);
  assert.deepEqual(data.context[sha(1)], { exclusions: null, boundary: 'changed', security: 3 });
  assert.deepEqual(data.context[sha(2)], { exclusions: null, boundary: null, security: undefined });
  assert.equal(data.loadOlder, undefined);
  assert.equal(data.sources, undefined);
});

test('a blank branch is no branch', async t => {
  serve(t, { 'summary.json': JSON.stringify(summaryOf({ source: { branch: '   ' }, commits: [commit(1)] })) });
  assert.equal(Object.hasOwn(await loadViewerData(undefined), 'branch'), false);
});

test('a summary that is not a repository summary is refused', async t => {
  const refused: unknown[] = [summaryOf({ schema: 'other' }), summaryOf({ commits: 'x' }), summaryOf({ commits: [commit(1, { sha: 'XYZ' })] }),
    summaryOf({ commits: [{ sha: sha(1) }] }), summaryOf({ commits: [commit(1)], blocks: ['history/' + 'a'.repeat(64) + '.json'] })];
  for (const body of refused) {
    serve(t, { 'summary.json': JSON.stringify(body) });
    await assert.rejects(loadViewerData(undefined), { message: 'Unsupported repository summary' }, JSON.stringify(body).slice(0, 60));
  }
  serve(t, {});
  await assert.rejects(loadViewerData(undefined), { message: 'Could not load the repository summary' });
});

function history(blockCount = 1) {
  const recent = Array.from({ length: summaryBlockSize }, (_, index) => commit(index + 1, { values: { 0: index } }));
  const names = Array.from({ length: blockCount }, (_, block) => `history/${block.toString(16).padStart(64, 'a')}.json`);
  return { recent, names };
}

test('older history is read block by block, its rows join the history and its metrics are put at the positions of the history\'s list', async t => {
  const { recent, names } = history(2);
  const blockRows = (start: number) => Array.from({ length: summaryBlockSize }, (_, index) => commit(start + index, { values: { 0: 100, 1: 7 } }));
  serve(t, {
    'summary.json': JSON.stringify(summaryOf({ commits: recent, blocks: names, metrics: [metric('lines')] })),
    [names[0]!]: JSON.stringify(summaryOf({ commits: blockRows(5000), metrics: [metric('complexity'), metric('lines')] })),
    [names[1]!]: JSON.stringify(summaryOf({ commits: blockRows(9000), metrics: [metric('lines')] })),
  });
  const data = await loadViewerData(undefined);
  assert.equal(data.total, summaryBlockSize * 3);
  assert.equal(data.reports.length, summaryBlockSize);
  const older = await data.loadOlder!();
  assert.equal(older.length, summaryBlockSize * 2);
  assert.equal(data.reports.length, summaryBlockSize * 3);
  assert.deepEqual(data.metrics?.map(item => item.id), ['lines', 'complexity']);
  // The first block lists complexity before lines: its column 1 (lines) lands at position 0, its column 0 at position 1.
  assert.deepEqual((older[0] as { values?: unknown }).values, { 0: 7, 1: 100 });
  assert.deepEqual((older[summaryBlockSize] as { values?: unknown }).values, { 0: 100, 1: 7 });
  assert.deepEqual(data.quality[sha(5000)], quality);
  assert.deepEqual(data.context[sha(9000)], { exclusions: null, boundary: null, security: undefined });
});

test('a block that is not a full history block rejects the older history and adds nothing', async t => {
  const { recent, names } = history();
  serve(t, { 'summary.json': JSON.stringify(summaryOf({ commits: recent, blocks: names })),
    [names[0]!]: JSON.stringify(summaryOf({ commits: [commit(5000)] })) });
  const data = await loadViewerData(undefined);
  await assert.rejects(data.loadOlder!(), { message: 'Invalid viewer history block' });
  assert.equal(data.reports.length, summaryBlockSize);
});

const report: Report = {
  schema: reportSchema, subject: { kind: 'commit', id: sha(1) }, generatedAt: '2026-01-01T00:00:00.000Z', committedAt: '2026-01-01T00:00:00.000Z',
  appliedConfig: { profile: 'current' },
  definitions: { [definitions.lines]: 'Physical lines', [definitions.complexity]: 'Cyclomatic complexity' },
  status: 'complete', scope: { files: 1, parsed: 1 }, diagnostics: [], findings: [],
  measurements: [{ definition: definitions.lines, target: 'file', path: 'src/a.js', value: 3 },
    { definition: definitions.complexity, target: 'function', path: 'src/a.js', line: 1, name: 'first', value: 2 }],
};
const revised: Report = { ...report, findings: [{ tool: 'fixture', rule: 'sample', category: 'structure', level: 'low', message: 'new', path: 'src/a.js', line: 1, endLine: 1 }] };

test('an inspection is loaded from its detail file, and nothing is loaded for a commit the summary has no detail for', async t => {
  const files = await siteFiles([report]);
  const served = serve(t, Object.fromEntries(files));
  const data = await loadViewerData(undefined);
  assert.equal(await data.loadDetails(sha(9)), null);
  const asset = await data.loadDetails(sha(1));
  assert.equal(asset?.sha, sha(1));
  assert.ok(asset?.inspection.metrics.files.some(file => file.path === 'src/a.js'));
  assert.ok(served.every(call => call.cache === undefined));
});

test('a local viewer reads inspections from the inspection folder only, so a detail path of an export is not fetched and gives no inspection', async t => {
  const detail = `details/${sha(1)}-${'0'.repeat(64)}.json`;
  const served = serve(t, { 'summary.json': JSON.stringify(summaryOf({ commits: [commit(1, { detail })] })) });
  const data = await loadViewerData('local');
  assert.equal(await data.loadDetails(sha(1)), null);
  assert.deepEqual(served.map(call => call.name), ['summary.json', 'summary.json']);
  assert.equal(served[1]!.cache, 'reload');
});

test('when a detail file is gone because the export was replaced, the summary is read again and the change is reported', async t => {
  const first = await siteFiles([report]);
  const second = await siteFiles([revised]);
  assert.notEqual([...first.keys()].find(name => name.startsWith('details/')), [...second.keys()].find(name => name.startsWith('details/')));
  let replaced = false;
  const served = serve(t, new Proxy({}, { get: (_, name: string) => (replaced ? second : first).get(name) }));
  const data = await loadViewerData(undefined);
  replaced = true;
  await assert.rejects(data.loadDetails(sha(1)), error => error instanceof ViewerSummaryChanged && error.message === 'The repository summary changed');
  assert.equal(served.filter(call => call.name === 'summary.json').at(-1)?.cache, 'reload');
});

test('a detail file that failed once is read again past the browser cache when the summary still names it', async t => {
  const files = await siteFiles([report]);
  const detail = [...files.keys()].find(name => name.startsWith('details/') && name.endsWith('.json'))!;
  const served = serve(t, { ...Object.fromEntries(files), [detail]: (call: number) => call === 0 ? undefined : files.get(detail)! });
  const data = await loadViewerData(undefined);
  assert.equal((await data.loadDetails(sha(1)))?.sha, sha(1));
  assert.equal(served.filter(call => call.name === detail).map(call => call.cache).join(), ',reload');
});

test('a summary that cannot be read again gives no inspection and no error', async t => {
  const detail = `details/${sha(1)}-${'0'.repeat(64)}.json`;
  serve(t, { 'summary.json': (call: number) => call === 0 ? JSON.stringify(summaryOf({ commits: [commit(1, { detail })] })) : undefined });
  const data = await loadViewerData(undefined);
  assert.equal(await data.loadDetails(sha(1)), null);
});

test('a commit that moved into an older block is looked up there when the summary is read again, and a changed detail there is reported', async t => {
  const { names } = history();
  const detail = `details/${sha(1)}-${'0'.repeat(64)}.json`;
  const other = `details/${sha(1)}-${'1'.repeat(64)}.json`;
  const recent = (from: number) => Array.from({ length: summaryBlockSize }, (_, index) => commit(from + index, index === 0 && from === 1 ? { detail } : {}));
  const block = (named: string) => JSON.stringify(summaryOf({ commits: Array.from({ length: summaryBlockSize },
    (_, index) => commit(index === 0 ? 1 : 20000 + index, index === 0 ? { detail: named } : {})) }));
  let blockDetail = detail;
  const served = serve(t, {
    'summary.json': (call: number) => JSON.stringify(call === 0 ? summaryOf({ commits: recent(1) }) : summaryOf({ commits: recent(5000), blocks: names })),
    [names[0]!]: () => block(blockDetail),
  });
  const data = await loadViewerData(undefined);
  assert.equal(await data.loadDetails(sha(1)), null);
  assert.deepEqual(served.map(call => call.name), ['summary.json', detail, 'summary.json', names[0], detail]);
  // The summary and the inspection are read past the cache; a history block is immutable and is not.
  assert.deepEqual(served.slice(2).map(call => call.cache), ['reload', undefined, 'reload']);
  blockDetail = other;
  await assert.rejects(data.loadDetails(sha(1)), ViewerSummaryChanged);
});

test('an older block that cannot be read gives no inspection and no error', async t => {
  const { names } = history();
  const detail = `details/${sha(1)}-${'0'.repeat(64)}.json`;
  const rows = Array.from({ length: summaryBlockSize }, (_, index) => commit(index + 1, index === 0 ? { detail } : {}));
  serve(t, { 'summary.json': (call: number) => JSON.stringify(call === 0 ? summaryOf({ commits: rows })
    : summaryOf({ commits: rows.slice(1).concat(commit(9999)), blocks: names })) });
  const data = await loadViewerData(undefined);
  assert.equal(await data.loadDetails(sha(1)), null);
});
