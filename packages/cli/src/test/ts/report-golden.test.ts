import { siteFiles } from './helpers/site-files.js';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { definitions } from '@repometry/core/internal/model/measurement.js';
import type { ObjectSource } from '@repometry/report/internal/json/store/report-tree.js';
import { readStoredReport, reportSchema } from '@repometry/report/internal/json/validation/report.js';
import type { Report } from '@repometry/report/internal/json/validation/report.js';
import { packJson } from '@repometry/report/internal/json/wire/compact-json.js';
import { inspectionPageRoute, packedIndexRoute } from '@repometry/report/internal/json/wire/inspection-pages.js';

const site = await import('@repometry/report/internal/html/site/export-site.js');

const sha = '4'.repeat(40);
const report: Report = {
  schema: reportSchema,
  subject: { kind: 'commit', id: sha },
  generatedAt: '2026-11-20T00:00:00.000Z',
  committedAt: '2026-11-19T00:00:00.000Z',
  appliedConfig: { profile: 'fixture', source: { excludedPaths: ['vendor/**'], excludedDirectories: ['node_modules'] } },
  definitions: { [definitions.lines]: 'Physical lines', [definitions.coverage]: 'Line coverage' },
  status: 'complete',
  scope: { files: 1, parsed: 1 },
  measurements: [
    { definition: definitions.lines, target: 'file', path: 'src/example.js', value: 8 },
    { definition: definitions.coverage, target: 'repository', value: 0.75, covered: 3, total: 4 },
  ],
  diagnostics: [],
};

/** The digest of each JSON, SVG and detail file of an export, by name under its mode. */
function exportDigests(files: Map<string, Buffer>, mode: string): Record<string, string> {
  const digests: Record<string, string> = {};
  for (const [name, bytes] of files) {
    if (!name.endsWith('.json') && !name.endsWith('.svg') && !name.startsWith('details/')) continue;
    // Compressed files are named and compared by their content: gzip bytes differ between platforms.
    const page = inspectionPageRoute.test(name);
    const compressed = page || packedIndexRoute.test(name);
    const digest = createHash('sha256').update(compressed ? gunzipSync(bytes) : bytes).digest('hex');
    if (compressed) assert.equal(name, `details/${page ? 'page' : 'paths'}-${digest}.gz`);
    digests[mode + '/' + name] = digest;
  }
  return digests;
}

test('the report formats and export projections match the fixed baseline', async () => {
  const { committedAt, ...legacyFields } = report;
  const old = { ...legacyFields, schema: 'urn:repometry:schema:report:1' };
  const singleFile: ObjectSource = { read: () => Promise.reject(new Error('A single-file report reads no objects')) };
  await assert.rejects(readStoredReport(JSON.stringify(old), report.subject, singleFile), /Unsupported or missing report schema/);
  assert.deepEqual(await readStoredReport(JSON.stringify(packJson(report)), report.subject, singleFile), report);

  const files = await siteFiles([report], { title: 'Fixture' });
  assert.equal(files.has('history.json') || files.has('quality-history.json'), false);
  const actual = exportDigests(files, 'private');
  const baseline: unknown = JSON.parse(readFileSync('src/test/resources/architecture/report-golden.json', 'utf8'));
  assert.deepEqual(actual, baseline);
});

test('re-export keeps pages compressed differently and repairs a corrupt page', async t => {
  const output = await mkdtemp(join(tmpdir(), 'repometry-page-identity-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const reader = { list: async () => [report], read: async () => report };
  await site.exportSite(reader, output);
  const names = (await readdir(join(output, 'details'))).sort();
  const pages = names.map(name => 'details/' + name).filter(name => inspectionPageRoute.test(name));
  assert.ok(pages.length > 0);
  const alternate = new Map<string, Buffer>();
  for (const name of pages) {
    const bytes = await readFile(join(output, name));
    const content = gunzipSync(bytes);
    const otherBytes = gzipSync(content, { level: 0 });
    assert.notDeepEqual(otherBytes, bytes);
    assert.deepEqual(gunzipSync(otherBytes), content);
    assert.equal(name, `details/page-${createHash('sha256').update(content).digest('hex')}.gz`);
    await writeFile(join(output, name), otherBytes);
    alternate.set(name, otherBytes);
  }
  const summary = await readFile(join(output, 'summary.json'));
  const manifest = await readFile(join(output, 'export-files.json'));
  await site.exportSite(reader, output);
  assert.deepEqual((await readdir(join(output, 'details'))).sort(), names);
  assert.deepEqual(await readFile(join(output, 'summary.json')), summary);
  assert.deepEqual(await readFile(join(output, 'export-files.json')), manifest);
  for (const [name, bytes] of alternate) assert.deepEqual(await readFile(join(output, name)), bytes);

  const damaged = pages[0]!;
  await writeFile(join(output, damaged), 'not gzip');
  await site.exportSite(reader, output);
  assert.deepEqual(gunzipSync(await readFile(join(output, damaged))), gunzipSync(alternate.get(damaged)!));
});

test('the exported verdicts show a neutral dash and text before the viewer runs', async () => {
  const files = await siteFiles([], { title: 'Empty fixture' });
  const index = files.get('index.html')?.toString('utf8');
  assert.ok(index);
  for (const [mark, detail, type] of [
    ['maintainability', 'maintainability-detail', 'grade'],
    ['coverage-mark', 'coverage-detail', 'grade'],
    ['security-mark', 'security-detail', 'severity'],
    ['legal-mark', 'legal-detail', 'grade'],
  ]) {
    assert.match(index, new RegExp(`<span id="${mark}"[^>]*data-${type}="none"[^>]*>–</span>`));
    assert.ok(index.includes(`<span id="${detail}" class="verdict-detail">Not measured</span>`));
  }
});

test('viewer URLs identify the content of styles, modules and fetched data', async () => {
  const [first, second, repeat] = await Promise.all([
    siteFiles([report], { title: 'Fixture' }),
    siteFiles([{ ...report, generatedAt: '2026-11-21T00:00:00Z' }], { title: 'Fixture' }),
    siteFiles([report], { title: 'Fixture' }),
  ]);
  assert.deepEqual(first, repeat);
  const dataUrl = (files: Map<string, Buffer>) => files.get('viewer-data.js')!.toString().match(/summary\.json\?v=[0-9a-f]{64}/)?.[0];
  const styleUrl = (files: Map<string, Buffer>) => files.get('index.html')!.toString().match(/styles\.css\?v=[0-9a-f]{64}/)?.[0];
  const scriptUrl = (files: Map<string, Buffer>) => files.get('index.html')!.toString().match(/viewer\.js\?v=[0-9a-f]{64}/)?.[0];
  assert.ok(dataUrl(first) && styleUrl(first) && scriptUrl(first));
  assert.notEqual(dataUrl(first), dataUrl(second));
  assert.equal(styleUrl(first), styleUrl(second));
  assert.notEqual(scriptUrl(first), scriptUrl(second));
  assert.match(first.get('viewer.js')!.toString(), /from ['"]\.\/viewer-data\.js\?v=[0-9a-f]{64}['"]/);
  assert.match(first.get('viewer-changes.js')!.toString(), /summary\.json\?v=[0-9a-f]{64}/);
});
