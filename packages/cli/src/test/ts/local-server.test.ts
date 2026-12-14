import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { definitions } from '@repometry/core/internal/model/measurement.js';
import { reportSchema } from '@repometry/report/internal/json/validation/report.js';
import type { Report, ReportReader } from '@repometry/report/internal/json/validation/report.js';
import { serveSite } from '@repometry/report/internal/html/site/local-server.js';
import { LocalReportStore } from '@repometry/report/internal/json/store/local-store.js';

const sha = '1'.repeat(40);
const report: Report = {
  schema: reportSchema, subject: { kind: 'commit', id: sha }, generatedAt: '2026-01-01T00:00:00.000Z', committedAt: '2026-01-01T00:00:00.000Z',
  appliedConfig: { profile: 'current' },
  definitions: { [definitions.lines]: 'Physical lines', [definitions.complexity]: 'Cyclomatic complexity' }, status: 'complete', scope: { files: 1, parsed: 1 },
  measurements: [{ definition: definitions.lines, target: 'file', path: 'measured.js', value: 3 },
    { definition: definitions.complexity, target: 'function', path: 'measured.js', line: 1, name: 'first', value: 2 }],
  diagnostics: [{ operation: 'parse', state: 'partial', message: 'skipped', path: 'diagnosed.js' }],
  findings: [{ tool: 'fixture', rule: 'sample', category: 'structure', level: 'low', message: 'm', path: 'found.js', line: 1, endLine: 1,
    related: [{ path: 'related.js', line: 1, endLine: 1 }] }],
  pluginData: { metrics: [], measured: [], rules: [], products: {},
    inventory: [{ path: 'inventoried.js', lines: 1, language: 'javascript', analysed: true }] },
} as unknown as Report;

/** Serves the report through a reader that has no summary index, so every report is held from the start. */
const unindexed: ReportReader = { list: async () => [report], read: async () => { throw new Error('unexpected read'); } };

async function served(t: { after(fn: () => void): void }, reader: ReportReader, source = true) {
  const reads: string[] = [];
  const access = source ? { async read(revision: string, path: string) { reads.push(`${revision}/${path}`); return Buffer.from(`source of ${path}`); } } : undefined;
  const site = await serveSite(reader, 0, {}, access);
  t.after(site.close);
  return { site, reads, get: (path: string) => fetch(new URL(path, site.url)) };
}

test('the local site serves a private-marked index as a local one and answers an unknown asset with 404', async t => {
  const { get } = await served(t, unindexed);
  const index = await get('/');
  assert.equal(index.status, 200);
  const html = await index.text();
  assert.ok(html.includes('name="repometry-view" content="local"'));
  assert.ok(!html.includes('content="private"'));
  assert.equal((await get('/nothing.js')).status, 404);
  assert.equal((await get('/inspection/' + sha + '-' + '0'.repeat(64) + '.json')).status, 404);
});

test('a source is served only for a path the inspection of that commit lists, whatever the report holds it under', async t => {
  const { get, reads } = await served(t, unindexed);
  for (const path of ['measured.js', 'diagnosed.js', 'found.js', 'related.js', 'inventoried.js']) {
    const reply = await get(`/sources/${sha}/${path}`);
    assert.deepEqual([path, reply.status, await reply.text()], [path, 200, `source of ${path}`]);
    assert.equal(reply.headers.get('content-type'), 'text/plain; charset=utf-8');
  }
  for (const name of [`${sha}/unlisted.js`, `${'2'.repeat(40)}/measured.js`, `${sha}/%2e%2e/measured.js`, `${sha}/measured.js/..%2Fmeasured.js`]) {
    assert.equal((await get(`/sources/${name}`)).status, 404, name);
  }
  assert.equal(reads.length, 5);
});

test('without a source reader the local site serves no source', async t => {
  const { get } = await served(t, unindexed, false);
  assert.equal((await get(`/sources/${sha}/measured.js`)).status, 404);
});

test('an indexed store lists sources too, answers 404 for a commit it does not hold and 500 for a store that fails', async t => {
  const root = await mkdtemp(join(tmpdir(), 'repometry-local-server-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new LocalReportStore(root);
  await store.save(report);
  const { get } = await served(t, store);
  assert.equal((await get(`/sources/${sha}/measured.js`)).status, 200);
  assert.equal((await get(`/sources/${sha}/unlisted.js`)).status, 404);
  assert.equal((await get(`/sources/${'2'.repeat(40)}/measured.js`)).status, 404);
  const failing = Object.assign(Object.create(store) as LocalReportStore, { read: async () => { throw new Error('disk failure'); } });
  const broken = await served(t, failing);
  const reply = await broken.get(`/sources/${sha}/measured.js`);
  assert.deepEqual([reply.status, await reply.text()], [500, '']);
});

test('closing the local site closes the source reader it was given', async () => {
  let closed = 0;
  const site = await serveSite(unindexed, 0, {}, { async read() { return undefined; }, close: () => { closed++; } });
  site.close();
  assert.equal(closed, 1);
});
