import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { OsvClient } from '../../main/ts/plugins/advisories/osv.js';
import { reportAdvisories } from '@repometry/core/internal/model/dependency-advisory.js';
import type { AdvisoryRecord } from '@repometry/core/internal/model/dependency-advisory.js';
import { AdvisorySession } from '../../main/ts/plugins/advisories/lookup.js';
import { answerAdvisoryRequest, RangeAdvisoryClient } from '../../main/ts/cli/range-advisories.js';
import { publicRegistryOrigins } from '../../main/ts/plugins/legal/public-registry-origins.js';
import { trimAdvisory } from '../../main/ts/plugins/advisories/record.js';
import { inspectWithOptions } from '../../main/ts/compose/inspect.js';
import { loadPlugins } from '../../main/ts/compose/load-plugins.js';
import { LocalReportStore } from '../../main/ts/report/json/store/local-store.js';
import { commitSummary } from '../../main/ts/report/json/projections/commit-summary.js';
import { exportSite } from '../../main/ts/report/html/site/export-site.js';
import { decodeDependencyAsset } from '../../main/ts/report/json/wire/dependency-table.js';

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
  return { client: new OsvClient(origin), origin };
}

type Query = { package: { purl: string }; page_token?: string };
async function body(request: IncomingMessage): Promise<{ queries: Query[] }> {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

test('OSV queries versioned package URLs in bounded batches and follows only incomplete pages', async t => {
  const requests: Query[][] = [];
  const small = 'pkg:npm/%40example/first@1.0.0';
  const inputs = [small, ...Array.from({ length: 1000 }, (_, index) => `pkg:npm/example-${index}@2.0.0`)];
  const { client } = await server(t, async (request, response) => {
    response.setHeader('content-type', 'application/json');
    if (request.url === '/v1/vulns/OSV-example') {
      assert.equal(request.method, 'GET');
      response.end(JSON.stringify({ id: 'OSV-example', modified: newDate }));
      return;
    }
    assert.equal(request.method, 'POST');
    assert.equal(request.url, '/v1/querybatch');
    const { queries } = await body(request);
    requests.push(queries);
    const results = queries.map(({ package: { purl }, page_token }) => purl !== small ? {}
      : page_token === undefined ? { vulns: [{ id: 'OSV-example', modified: oldDate }], next_page_token: 'next' }
        : { vulns: [{ id: 'OSV-example', modified: newDate }, { id: 'OSV-other', modified: oldDate }] });
    response.end(JSON.stringify({ results }));
  });
  const signal = AbortSignal.timeout(3000);
  const results = await client.query([...inputs, small], signal);
  assert.equal(results.size, inputs.length);
  assert.deepEqual(requests.map(batch => batch.length), [1000, 1, 1]);
  assert.deepEqual(requests[0]![0], { package: { purl: small } });
  assert.deepEqual(requests[1], [{ package: { purl: small }, page_token: 'next' }]);
  assert.deepEqual(results.get(small), [{ id: 'OSV-example', modified: newDate }, { id: 'OSV-other', modified: oldDate }]);
  assert.deepEqual(results.get(inputs[1]!), []);
  assert.deepEqual(await client.advisory('OSV-example', signal), { id: 'OSV-example', modified: newDate });
});

test('OSV errors fail the query instead of returning empty matches', async t => {
  let requests = 0;
  const { client } = await server(t, async (request, response) => {
    requests++;
    const { queries } = await body(request);
    response.end(JSON.stringify({ results: queries.map(() => ({ next_page_token: 'repeated' })) }));
  });
  await assert.rejects(client.query(['pkg:npm/example@1.0.0'], AbortSignal.timeout(3000)), /repeated a pagination token/);
  assert.equal(requests, 2);
  const aborted = AbortSignal.abort();
  await assert.rejects(client.query(['pkg:npm/example@1.0.0'], aborted), /OSV check timed out/);
  assert.throws(() => client.advisory('../elsewhere', AbortSignal.timeout(1000)), /Invalid OSV advisory ID/);
});

test('parallel range clients share in-flight and completed advisory lookups, including empty results', async t => {
  const id = 'OSV-range';
  const flagged = 'pkg:npm/public-fixture@1.0.0';
  const clean = 'pkg:npm/clean-fixture@2.0.0';
  const next = 'pkg:npm/public-fixture@1.1.0';
  let modified = oldDate;
  const queries: string[] = [];
  let downloads = 0;
  const { client } = await server(t, async (request, response) => {
    if (request.method === 'POST') {
      const list = (await body(request)).queries.map(query => query.package.purl);
      queries.push(...list);
      response.end(JSON.stringify({ results: list.map(purl => purl === clean ? {} : { vulns: [{ id, modified }] }) }));
    } else {
      assert.equal(request.url, `/v1/vulns/${id}`);
      downloads++;
      response.end(JSON.stringify({ id, modified }));
    }
  });
  const lookup = new AdvisorySession(client);
  const records = new Map<string, AdvisoryRecord>();
  const store = {
    readAdvisory: async (id: string) => records.get(id),
    writeAdvisory: async (record: AdvisoryRecord) => { records.set(record.id, record); },
  };
  const connect = () => {
    const worker = new RangeAdvisoryClient(async request => { worker.receive(await answerAdvisoryRequest(request, lookup, store)); });
    return worker;
  };
  const first = connect();
  const second = connect();
  const signal = AbortSignal.timeout(3000);
  const [before, other] = await Promise.all([first.query([flagged, clean], signal), second.query([flagged, clean], signal)]);
  assert.deepEqual(before, other);
  assert.deepEqual(before.get(clean), []);
  assert.deepEqual(queries, [flagged, clean]);
  const ref = before.get(flagged)![0]!;
  const [record, same] = await Promise.all([first.record(ref, signal), second.record(ref, signal)]);
  assert.equal(record, same);
  assert.equal(downloads, 1);
  modified = newDate;
  const after = await second.query([clean, next], signal);
  assert.deepEqual(queries, [flagged, clean, next]);
  assert.equal((await first.record(after.get(next)![0]!, signal)).modified, newDate);
  assert.equal((await second.record(ref, signal)).modified, newDate);
  assert.equal(records.get(id)?.modified, newDate);
  assert.equal(downloads, 2);
});

test('registry evidence excludes mirrors, credentials, and ambiguous Bundler remotes', async () => {
  const uv = `version = 1
[[package]]
name = "public"
version = "1.0"
source = { registry = "https://pypi.org/simple" }
[[package]]
name = "mirror"
version = "1.0"
source = { registry = "https://mirror.example/simple" }
[[package]]
name = "authenticated"
version = "1.0"
source = { registry = "https://name:p@pypi.org/simple" }
`;
  const gem = `GEM
  remote: https://rubygems.org/
  specs:
    public (1.0)

GEM
  remote: https://rubygems.org/
  remote: https://private.example/
  specs:
    ambiguous (1.0)

DEPENDENCIES
  public
  ambiguous
`;
  const dart = `packages:
  public:
    dependency: transitive
    description:
      name: public
      url: "https://pub.dev"
    source: hosted
    version: "1.0.0"
`;
  const origins = await publicRegistryOrigins([
    { path: 'uv.lock', bytes: Buffer.from(uv) }, { path: 'Gemfile.lock', bytes: Buffer.from(gem) },
    { path: 'pubspec.lock', bytes: Buffer.from(dart) },
  ]);
  assert.deepEqual([...origins], [
    ['uv.lock', new Set(['pkg:pypi/public@1.0'])], ['Gemfile.lock', new Set(['pkg:gem/public@1.0'])],
    ['pubspec.lock', new Set(['pkg:pub/public@1.0.0'])],
  ]);
});

test('advisory records derive CVSS base severity from v2, v3 and v4 vectors', () => {
  for (const [type, score, expected] of [
    ['CVSS_V2', 'AV:N/AC:L/Au:N/C:C/I:C/A:C', 10],
    ['CVSS_V3', 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H', 9.8],
    ['CVSS_V4', 'CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:H/VA:H/SC:N/SI:N/SA:N', 9.3],
  ]) {
    const record = trimAdvisory('OSV-example', { id: 'OSV-example', modified: oldDate, severity: [{ type, score }] });
    assert.equal(record.cvss?.score, expected);
    assert.equal(record.level, 'critical');
  }
  assert.equal(trimAdvisory('OSV-example', { id: 'OSV-example', modified: oldDate }).level, 'medium');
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
  const plugins = await loadPlugins(['advisories'], directory, undefined);
  const inspect = () => inspectWithOptions({ ...input, plugins }, { recordChurn: false });
  const checked = await inspect();
  assert.equal(checked.status, 'complete', JSON.stringify(checked.diagnostics));
  const result = reportAdvisories(checked.pluginData?.products);
  assert.ok(result?.state === 'checked');
  assert.equal(result.unchecked, 2);
  assert.deepEqual(result.links, [{ source: 0, package: '1', ids: [id] }]);
  const findings = checked.findings?.filter(row => row.tool === 'advisories');
  assert.equal(findings?.length, 1);
  const finding = findings![0]!;
  assert.equal(finding.category, 'security');
  assert.equal(finding.level, 'critical');
  assert.equal(finding.anchor, 'public-fixture');
  assert.equal(finding.path, 'package-lock.json');
  assert.ok(finding.line! > 1);
  assert.equal(finding.message, 'public-fixture 1.0.0 is affected by CVE-2099-23456: Test advisory. Fixed in 2.0.0.');
  assert.equal(downloads, 1);

  const store = new LocalReportStore(output);
  assert.deepEqual(await store.readAdvisory(id).then(item => item?.cvss), { vector, score: 9.8 });
  assert.deepEqual(await readdir(join(output, 'advisories')), [id + '.json']);
  await inspect();
  assert.equal(downloads, 1, 'unchanged advisory was read from the store');
  modified = newDate;
  await inspect();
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
  await store.save(commit);
  await exportSite(store, html);
  const [asset] = await readdir(join(html, 'dependencies'));
  const dependency = decodeDependencyAsset(await readFile(join(html, 'dependencies', asset!), 'utf8'));
  assert.equal(dependency.advisories?.[0]?.alias, 'CVE-2099-23456');
  assert.deepEqual(dependency.advisories?.[0]?.fixed, ['2.0.0']);
  assert.deepEqual(dependency.inputs[0]?.packages.find(({ name }) => name === 'public-fixture')?.advisories, [0]);
  assert.equal(dependency.inputs[0]?.packages.find(({ name }) => name === 'private-fixture')?.advisories, undefined);
  withdrawn = true;
  modified = '2026-01-02T12:00:00.000Z';
  const afterWithdrawal = await inspect();
  assert.equal(afterWithdrawal.findings?.some(row => row.tool === 'advisories'), false);
  assert.equal(commitSummary(afterWithdrawal).dependencies?.vulnerable, 0);
  fail = true;
  const failed = await inspect();
  assert.equal(reportAdvisories(failed.pluginData?.products)?.state, 'not-checked');
  assert.ok(failed.diagnostics.some(row => row.message === 'Advisories not checked: OSV returned HTTP 503'));
  assert.equal(commitSummary(failed).dependencies?.vulnerable, undefined);
  assert.equal(commitSummary(failed).dependencies?.advisoryStatus, 'not-checked');
  assert.equal(failed.findings?.some(row => row.tool === 'advisories'), false);
});
