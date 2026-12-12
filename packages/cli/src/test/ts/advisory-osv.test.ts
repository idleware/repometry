import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { reportAdvisories, reportAdvisoryRecords } from '@repometry/core/internal/model/dependency-advisory.js';
import type { JsonValue } from '@repometry/core/internal/model/plugin-data.js';
import { inspectWithOptions } from '../../main/ts/compose/inspect.js';
import { loadPlugins } from '../../main/ts/compose/load-plugins.js';
import { LocalReportStore } from '@repometry/report/internal/json/store/local-store.js';
import { commitSummary } from '@repometry/report/internal/json/projections/commit-summary.js';
import { validateSummaryRow } from '@repometry/report/internal/json/validation/summary-validation.js';
import { exportSite } from '@repometry/report/internal/html/site/export-site.js';
import { exportedInventories } from './helpers/dependency-files.js';

const oldDate = '2025-12-01T12:00:00.000Z';
const newDate = '2026-01-01T12:00:00.000Z';

async function server(t: TestContext, reply: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>) {
  const http = createServer((request, response) => {
    Promise.resolve().then(() => reply(request, response)).catch(error => {
      response.writeHead(500).end(String(error));
    });
  });
  http.listen(0, '127.0.0.1');
  t.after(() => { http.closeAllConnections(); http.close(); });
  await once(http, 'listening');
  const address = http.address();
  assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  return { origin };
}

type Query = { package: { purl: string }; page_token?: string };
async function body(request: IncomingMessage): Promise<{ queries: Query[] }> {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

test('an advisory check with no public registry evidence completes without a request or diagnostic', async t => {
  const root = await mkdtemp(join(tmpdir(), 'repometry-advisories-skipped-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'repo');
  const output = join(root, 'store');
  await mkdir(directory);
  const packages = {
    '': { name: 'test-project', dependencies: { 'private-fixture': '1.0.0' } },
    'node_modules/private-fixture': { version: '1.0.0', license: 'MIT', resolved: 'https://registry.internal/private.tgz' },
  };
  await writeFile(join(directory, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages }));
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected network request'); });
  const plugins = await loadPlugins([{ use: '@repometry/advisories' }], directory, undefined);
  const report = await inspectWithOptions({ directory, output, source: { workingTree: true }, plugins }, { recordChurn: false });
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(report.status, 'complete');
  assert.deepEqual(report.diagnostics, []);
  assert.deepEqual(reportAdvisories(report.pluginData?.products), {
    source: 'osv.dev', state: 'not-checked', unchecked: 1, reason: 'No dependencies that can be checked',
  });
  const row = commitSummary(report);
  assert.equal(row.dependencies?.advisoryStatus, 'not-checked');
  assert.equal(row.dependencies?.advisoryReason, 'No dependencies that can be checked');
  assert.equal(row.dependencies?.vulnerable, undefined);
  assert.equal(validateSummaryRow(row), true);
  assert.equal(validateSummaryRow({ ...row, dependencies: { ...row.dependencies, advisoryReason: ' ' } }), false);
});

test('advisories is opt-in and persists shared records, finding locations and an as-of result through HTML export', async t => {
  const root = await mkdtemp(join(tmpdir(), 'repometry-advisories-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'repo');
  const output = join(root, 'store');
  const html = join(root, 'html');
  await mkdir(directory);
  const purl = 'pkg:npm/public-fixture@1.0.0';
  const packages = {
    '': { name: 'test-project', dependencies: { 'public-fixture': '1.0.0', 'private-fixture': '1.0.0' } },
    'node_modules/public-fixture': { version: '1.0.0', license: 'MIT',
      resolved: 'https://registry.npmjs.org/public-fixture/-/public-fixture-1.0.0.tgz' },
    'node_modules/private-fixture': { version: '1.0.0', license: 'MIT', resolved: 'https://registry.internal/private.tgz' },
    'node_modules/path-fixture': { version: '1.0.0', license: 'MIT', resolved: 'file:fixtures/path' },
  };
  await writeFile(join(directory, 'index.js'), 'export const answer = 42;\n');
  await writeFile(join(directory, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages }, null, 2));

  const id = 'OSV-testing';
  let modified = oldDate;
  let requests = 0;
  let downloads = 0;
  let fail = false;
  let withdrawn = false;
  const vector = 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H';
  const { origin } = await server(t, async (request, response) => {
    requests++;
    if (fail) {
      response.writeHead(503).end();
    } else if (request.method === 'POST') {
      assert.equal(request.url, '/v1/querybatch');
      assert.deepEqual(await body(request), { queries: [{ package: { purl } }] });
      response.end(JSON.stringify({ results: [{ vulns: [{ id, modified }] }] }));
    } else {
      downloads++;
      assert.equal(request.url, `/v1/vulns/${id}`);
      response.end(JSON.stringify({
        id, modified, aliases: ['CVE-2099-23456'], summary: 'Test advisory',
        ...(withdrawn ? { withdrawn: modified } : {}),
        severity: [{ type: 'CVSS_V3', score: vector }],
        affected: [{ package: { ecosystem: 'npm', name: 'public-fixture' },
          ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '2.0.0' }] }] }],
      }));
    }
  });
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (input: URL, options?: RequestInit) => {
    assert.equal(input.origin, 'https://api.osv.dev');
    return realFetch(new URL(input.pathname, origin), options);
  });
  const input = { directory, output, source: { workingTree: true } } as const;
  const without = await inspectWithOptions(input, { recordChurn: false });
  assert.equal(requests, 0);
  assert.equal(reportAdvisories(without.pluginData?.products), undefined);
  const existingPlugin = await loadPlugins([{ use: '@repometry/advisories' }], directory, undefined);
  const inspect = async (plugins = existingPlugin) => inspectWithOptions({ ...input, plugins }, { recordChurn: false });
  const newRun = async () => inspect(await loadPlugins([{ use: '@repometry/advisories' }], directory, undefined));
  const excluded = await loadPlugins([{ use: '@repometry/advisories', exclude: ['package-lock.json'] }], directory, undefined);
  const scopedOut = await inspect(excluded);
  assert.equal(requests, 0);
  assert.equal(reportAdvisories(scopedOut.pluginData?.products)?.state, 'not-checked');
  const checked = await inspect();
  assert.equal(checked.status, 'complete', JSON.stringify(checked.diagnostics));
  const result = reportAdvisories(checked.pluginData?.products);
  assert.ok(result?.state === 'checked');
  assert.equal(reportAdvisoryRecords(checked.pluginData?.products)?.[0]?.id, id);
  assert.equal(result.unchecked, 2);
  assert.deepEqual(result.links, [{ source: 0, package: '1', ids: [id] }]);
  const findings = checked.findings?.filter(row => row.tool === 'advisories');
  assert.equal(findings?.length, 1);
  const finding = findings![0]!;
  assert.equal(finding.category, 'security');
  assert.equal(finding.level, 'critical');
  // One advisory is what the issue is about, so an ignore entry can name it.
  assert.equal(finding.anchor, 'CVE-2099-23456');
  assert.equal(finding.path, 'package-lock.json');
  const ignored = await inspectWithOptions({ ...input, plugins: existingPlugin,
    ignore: [{ check: 'vulnerable-dependency', anchor: 'CVE-2099-23456', reason: 'Not reachable from our code.' }] }, { recordChurn: false });
  assert.equal(ignored.findings?.some(row => row.tool === 'advisories'), false);
  const other = await inspectWithOptions({ ...input, plugins: existingPlugin,
    ignore: [{ check: 'vulnerable-dependency', anchor: ['CVE-2099-1', 'GHSA-none'], reason: 'Other advisories.' }] }, { recordChurn: false });
  assert.equal(other.findings?.filter(row => row.tool === 'advisories').length, 1);
  assert.ok(finding.line! > 1);
  assert.equal(finding.message, 'public-fixture 1.0.0 is affected by CVE-2099-23456: Test advisory. Fixed in 2.0.0.');
  assert.equal(downloads, 1);

  const store = new LocalReportStore(output);
  assert.deepEqual(await store.readAdvisory(id).then(item => item?.cvss), { vector, score: 9.8 });
  assert.deepEqual(await readdir(join(output, 'advisories')), [id + '.json']);
  await inspect();
  assert.equal(downloads, 1, 'the same plugin session reuses an unchanged advisory');
  modified = newDate;
  await newRun();
  assert.equal(downloads, 2, 'new OSV modification is downloaded');
  assert.equal((await store.readAdvisory(id))?.modified, newDate);

  const commit = { ...checked, subject: { kind: 'commit', id: 'a'.repeat(40) } } as const;
  const summary = commitSummary(commit);
  assert.equal(summary.counts?.security?.critical, 1);
  assert.equal(summary.dependencies?.vulnerable, 1);
  assert.equal(summary.dependencies?.withFindings, 1);
  const withLegal = { ...commit, findings: [...commit.findings ?? [],
    ...['public-fixture', 'private-fixture'].map(anchor => ({ tool: 'licenses', rule: 'unknown-license',
      category: 'legal' as const, level: 'medium' as const, message: 'Unknown license', path: 'package-lock.json', anchor }))] };
  assert.equal(commitSummary(withLegal).dependencies?.withFindings, 2);
  assert.equal(summary.dependencies?.advisoryCheckedAt, result.checkedAt);
  assert.equal(summary.dependencies?.advisoryReason, undefined);
  assert.equal(validateSummaryRow({ ...summary, dependencies: { ...summary.dependencies, advisoryReason: 'Reason' } }), false);
  await store.save(commit);
  await exportSite(store, html);
  const [dependency] = await exportedInventories(html);
  assert.ok(dependency);
  assert.equal(dependency.advisories?.[0]?.alias, 'CVE-2099-23456');
  assert.deepEqual(dependency.advisories?.[0]?.fixed, ['2.0.0']);
  assert.deepEqual(dependency.inputs[0]?.packages.find(({ name }) => name === 'public-fixture')?.advisories, [0]);
  assert.equal(dependency.inputs[0]?.packages.find(({ name }) => name === 'private-fixture')?.advisories, undefined);
  withdrawn = true;
  modified = '2026-01-02T12:00:00.000Z';
  const afterWithdrawal = await newRun();
  assert.equal(afterWithdrawal.findings?.some(row => row.tool === 'advisories'), false);
  assert.equal(commitSummary(afterWithdrawal).dependencies?.vulnerable, 0);
  fail = true;
  const failed = await newRun();
  assert.equal(failed.status, 'partial');
  assert.equal(reportAdvisories(failed.pluginData?.products)?.state, 'not-checked');
  assert.ok(failed.diagnostics.some(row => row.message === 'Advisories not checked: OSV returned HTTP 503'));
  assert.equal(commitSummary(failed).dependencies?.vulnerable, undefined);
  assert.equal(commitSummary(failed).dependencies?.advisoryStatus, 'not-checked');
  assert.equal(commitSummary(failed).dependencies?.advisoryReason, 'OSV returned HTTP 503');
  assert.equal(failed.findings?.some(row => row.tool === 'advisories'), false);
});

test('advisory groups filter native npm labels before querying and are saved with the result', async t => {
  const root = await mkdtemp(join(tmpdir(), 'repometry-advisory-groups-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'repo');
  await mkdir(directory);
  const packages = {
    '': { name: 'test-project', dependencies: { production: '1.0.0' }, devDependencies: { development: '1.0.0' } },
    'node_modules/production': { version: '1.0.0', license: 'MIT',
      resolved: 'https://registry.npmjs.org/production/-/production-1.0.0.tgz' },
    'node_modules/development': { version: '1.0.0', license: 'MIT', dev: true,
      resolved: 'https://registry.npmjs.org/development/-/development-1.0.0.tgz' },
  };
  await writeFile(join(directory, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages }));
  const requests: string[][] = [];
  t.mock.method(globalThis, 'fetch', async (url: URL, request: RequestInit) => {
    assert.equal(url.href, 'https://api.osv.dev/v1/querybatch');
    const { queries } = JSON.parse(request.body as string) as { queries: Query[] };
    requests.push(queries.map(query => query.package.purl));
    return Response.json({ results: queries.map(() => ({})) });
  });

  const use = '@repometry/advisories';
  const input = { directory, output: join(root, 'data'), source: { workingTree: true } } as const;
  const defaults = await loadPlugins([{ use }], directory, undefined);
  const all = await inspectWithOptions({ ...input, plugins: defaults });
  assert.deepEqual([...requests[0]!].sort(), ['pkg:npm/development@1.0.0', 'pkg:npm/production@1.0.0']);
  assert.equal(reportAdvisories(all.pluginData?.products)?.groups, undefined);

  const chosen = await loadPlugins([{ use, options: { groups: ['prod'] } }], directory, undefined);
  const report = await inspectWithOptions({ ...input, plugins: chosen });
  assert.deepEqual(requests[1], ['pkg:npm/production@1.0.0']);
  const result = reportAdvisories(report.pluginData?.products);
  assert.equal(result?.state, 'checked');
  assert.equal(result.unchecked, 1);
  assert.deepEqual(result.groups, ['prod']);
  assert.equal(result.outsideGroups, 1);
  const row = commitSummary(report);
  assert.deepEqual(row.dependencies?.advisoryGroups, ['prod']);
  assert.equal(row.dependencies?.advisoryOutsideGroups, 1);
  assert.ok(validateSummaryRow(row));
  assert.equal(validateSummaryRow({ ...row, dependencies: { ...row.dependencies, advisoryOutsideGroups: 2 } }), false);

  const unmatched = await loadPlugins([{ use, options: { groups: ['production'] } }], directory, undefined);
  const excluded = await inspectWithOptions({ ...input, plugins: unmatched });
  assert.equal(requests.length, 2);
  assert.equal(excluded.status, 'complete');
  assert.deepEqual(excluded.diagnostics, []);
  assert.deepEqual(reportAdvisories(excluded.pluginData?.products), {
    source: 'osv.dev', state: 'not-checked', unchecked: 2, reason: 'All dependencies are outside the configured groups',
    groups: ['production'], outsideGroups: 2,
  });
  for (const groups of [[], ['prod', 'prod'], [''], [1], 'prod', null]) {
    await assert.rejects(loadPlugins([{ use, options: { groups } }], directory, undefined), /@repometry\/advisories.*options\/groups/);
  }
});

test('goDatabase options are checked against the advisories schema', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-advisory-options-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const use = '@repometry/advisories';
  const goDatabase = { url: 'https://mirror.example/osv/Go/all.zip', cacheDir: '.cache/osv', maxAgeMinutes: 0, maxSizeMiB: 128 };
  assert.ok((await loadPlugins([{ use, options: { baseUrl: 'https://mirror.example/osv', goDatabase } }], directory, undefined)).length > 0);
  const invalid: JsonValue[] = [{ extra: true }, { url: 'mirror.example/go.zip' }, { url: 1 }, { cacheDir: '' }, { maxAgeMinutes: -1 },
    { maxAgeMinutes: 1.5 }, { maxSizeMiB: 0 }, { maxSizeMiB: 2048 }, { maxSizeMiB: '64' }, 'all.zip', null];
  for (const value of invalid) {
    await assert.rejects(loadPlugins([{ use, options: { goDatabase: value } }], directory, undefined),
      /@repometry\/advisories.*options\/goDatabase/, JSON.stringify(value));
  }
});
