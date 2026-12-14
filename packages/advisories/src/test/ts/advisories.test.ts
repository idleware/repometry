import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { OsvClient } from '../../main/ts/osv.js';
import { AdvisorySession } from '../../main/ts/lookup.js';
import { publicRegistryOrigins } from '../../main/ts/public-registry-origins.js';
import { trimAdvisory } from '../../main/ts/record.js';
import { osvScanTimeout, scanAdvisories } from '../../main/ts/scan.js';
import type { DependencySource } from '@repometry/core/internal/model/dependency-inventory.js';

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

test('the OSV client stops reading a response over its byte limit', async t => {
  const chunk = new Uint8Array(1024 * 1024);
  let cancelled = false;
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    pull(controller) {
      controller.enqueue(chunk);
    },
    cancel() { cancelled = true; },
  })));
  await assert.rejects(new OsvClient().advisory('OSV-fixture', AbortSignal.timeout(3000)), /OSV response exceeds 32 MiB/);
  assert.equal(cancelled, true);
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

test('OSV refuses a query reply whose shape it cannot trust instead of reading it as no matches', async t => {
  const reference = { id: 'OSV-example', modified: newDate };
  const cases: ReadonlyArray<[unknown, RegExp]> = [
    [{ results: [{ vulns: 'none' }] }, /invalid query page/],
    [{ results: [{ vulns: [], next_page_token: 7 }] }, /invalid query page/],
    [{ results: [7] }, /invalid query result/],
    [{ results: [{ vulns: [{ id: 'OSV-example' }] }] }, /invalid advisory reference/],
    [{ results: [{ vulns: [{ ...reference, id: '../elsewhere' }] }] }, /invalid advisory reference/],
    [{ results: [{ vulns: [{ ...reference, modified: 'yesterday' }] }] }, /invalid advisory reference/],
    [{ results: [] }, /different number of results/],
    [{ results: [{}, {}] }, /different number of results/],
    [{}, /different number of results/],
    [[], /different number of results/],
  ];
  let reply: unknown;
  const { client } = await server(t, (_request, response) => { response.end(JSON.stringify(reply)); });
  for (const [value, message] of cases) {
    reply = value;
    await assert.rejects(client.query(['pkg:npm/example@1.0.0'], AbortSignal.timeout(3000)), message, JSON.stringify(value));
  }
});

test('an advisory session shares in-flight and completed lookups, including empty results', async t => {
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
  const signal = AbortSignal.timeout(3000);
  const [before, other] = await Promise.all([lookup.query([flagged, clean], signal), lookup.query([flagged, clean], signal)]);
  assert.deepEqual(before, other);
  assert.deepEqual(before.get(clean), []);
  assert.deepEqual(queries, [flagged, clean]);
  const ref = before.get(flagged)![0]!;
  const [record, same] = await Promise.all([lookup.record(ref, signal), lookup.record(ref, signal)]);
  assert.equal(record, same);
  assert.equal(downloads, 1);
  modified = newDate;
  const after = await lookup.query([clean, next], signal);
  assert.deepEqual(queries, [flagged, clean, next]);
  assert.equal((await lookup.record(after.get(next)![0]!, signal)).modified, newDate);
  assert.equal((await lookup.record(ref, signal)).modified, newDate);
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

const critical = 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H';
const low = 'CVSS:3.1/AV:L/AC:H/PR:H/UI:R/S:U/C:L/I:N/A:N';
const trim = (fields: object) => trimAdvisory('OSV-example', { id: 'OSV-example', modified: oldDate, ...fields });

test('advisory records ignore scores that are mistyped, over-long, not text or not a vector of their type', () => {
  for (const severity of [
    [{ type: 'CVSS_V3', score: 'CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:H/VA:H/SC:N/SI:N/SA:N' }],
    [{ type: 'CVSS_V4', score: critical }], [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:N' }],
    [{ type: 'CVSS_V3', score: 'CVSS:2.0/' + critical.slice(9) }], [{ type: 'CVSS_V2', score: 'garbage' }],
    [{ type: 'OTHER', score: critical }], [{ type: 'CVSS_V3', score: 'x'.repeat(513) }, { type: 'CVSS_V3', score: 7 }, null],
  ]) {
    const record = trim({ severity });
    assert.equal(record.cvss, undefined, JSON.stringify(severity));
    assert.equal(record.level, 'medium');
  }
  assert.equal(trim({ severity: [{ type: 'CVSS_V2', score: 'CVSS:2.0/AV:N/AC:L/Au:N/C:C/I:C/A:C' }] }).cvss?.score, 10);
});

test('advisory records keep the highest valid score, the record score outranks the package scores, and spaces are trimmed', () => {
  const highest = trim({ severity: [{ type: 'CVSS_V3', score: low }, { type: 'CVSS_V3', score: `  ${critical} ` }] });
  assert.deepEqual(highest.cvss, { vector: critical, score: 9.8 });
  assert.equal(highest.level, 'critical');
  const recorded = trim({ severity: [{ type: 'CVSS_V3', score: low }],
    affected: [{ package: { ecosystem: 'npm', name: 'a' }, severity: [{ type: 'CVSS_V3', score: critical }] }] });
  assert.deepEqual([recorded.cvss?.score, recorded.level, recorded.affected[0]?.cvss?.score], [1.8, 'low', 9.8]);
  const derived = trim({ affected: [{ package: { ecosystem: 'npm', name: 'a' }, severity: [{ type: 'CVSS_V3', score: low }] },
    { package: { ecosystem: 'npm', name: 'b' }, severity: [{ type: 'CVSS_V3', score: critical }] }] });
  assert.deepEqual([derived.cvss?.score, derived.level], [9.8, 'critical']);
});

test('advisory records merge entries of one package, skip git ranges and unknown packages, and keep fixed versions once', () => {
  const entry = (name: string, severity: string, events: object[], type = 'SEMVER') => ({
    package: { ecosystem: 'npm', name }, severity: [{ type: 'CVSS_V3', score: severity }], ranges: [{ type, events }],
  });
  const record = trim({ affected: [
    entry('a', low, [{ introduced: '0' }, { fixed: ' 1.0.1 ' }]), entry('a', critical, [{ fixed: '1.0.1' }, { fixed: '2.0.0' }, { fixed: '' }]),
    entry('b', low, [{ fixed: 'abc' }], 'GIT'), { package: { ecosystem: 'Nope', name: 'c' } },
    { package: { ecosystem: 'npm', name: 'bad name' } }, { package: 'a' }, 'a',
  ] });
  assert.deepEqual(record.affected.map(({ purl, fixed, cvss }) => [purl, fixed, cvss?.score]), [
    ['pkg:npm/a', ['1.0.1', '2.0.0'], 9.8], ['pkg:npm/b', [], 1.8],
  ]);
});

test('advisory records link the first ADVISORY reference with a plain https URL, else the OSV page', () => {
  const urls = (...references: unknown[]) => trim({ references }).reference;
  assert.equal(urls({ type: 'WEB', url: 'https://web.example/' }, { type: 'ADVISORY', url: 'http://plain.example/' },
    { type: 'ADVISORY', url: 'https://user:secret@credentials.example/' }, { type: 'ADVISORY', url: 7 }, 'text',
    { type: 'ADVISORY', url: 'https://first.example/a b' }, { type: 'ADVISORY', url: 'https://second.example/' }),
  'https://first.example/a%20b');
  assert.equal(urls({ type: 'ADVISORY', url: 'javascript:alert(1)' }), 'https://osv.dev/vulnerability/OSV-example');
  assert.equal(trim({ references: 'https://osv.example/' }).reference, 'https://osv.dev/vulnerability/OSV-example');
});

test('advisory records are refused for a mismatched ID, an invalid ID, a bad modified date or a non-object', () => {
  for (const [id, value] of [['OSV-example', { id: 'OSV-other', modified: oldDate }], ['OSV-example', { id: 'OSV-example', modified: 'yesterday' }],
    ['OSV-example', { id: 'OSV-example' }], ['OSV-example', null], ['bad id', { id: 'bad id', modified: oldDate }]] as const) {
    assert.throws(() => trimAdvisory(id, value), /OSV returned an invalid advisory record/, JSON.stringify(value));
  }
});

test('advisory groups use exact native names and keep packages without labels', async () => {
  const packages = [
    { name: 'runtime', groups: ['peer', 'prod'] },
    { name: 'development', groups: ['dev'] },
    { name: 'unlabelled', groups: [] },
    { name: 'case-mismatch', groups: ['Prod'] },
  ].map(pkg => ({ ...pkg, id: pkg.name, version: '1.0.0', source: 'registry' as const, line: 1, endLine: 1 }));
  const source: DependencySource = {
    path: 'package-lock.json', packages, groups: [], licenseKinds: { osi: 0, other: 0, unknown: 4 },
    lockfile: { ecosystem: 'npm', format: 'npm', roots: [], edges: [], losses: [] },
  };
  let queried: readonly string[] | undefined;
  const checked = await scanAdvisories([source], new Map(), { groups: ['prod'], lookup: {
    async query(purls) { queried = purls; return new Map(); },
    async record() { throw new Error('No advisory record expected'); },
  } });
  assert.deepEqual(queried, ['pkg:npm/runtime@1.0.0', 'pkg:npm/unlabelled@1.0.0']);
  assert.equal(checked.result.state, 'checked');
  assert.equal(checked.result.unchecked, 2);
  assert.equal(checked.result.outsideGroups, 2);
});

test('only Yarn, pnpm and Bun packages the lockfile proves public are sent to OSV', async () => {
  const yarn = [
    '# yarn lockfile v1', '',
    'left-pad@^1.3.0:', '  version "1.3.0"', '  resolved "https://registry.yarnpkg.com/left-pad/-/left-pad-1.3.0.tgz#abc"', '',
    '"@corp/secret@^1.0.0":', '  version "1.0.0"', '  resolved "https://npm.corp.example/@corp/secret/-/secret-1.0.0.tgz#def"', '',
  ].join('\n');
  const origins = await publicRegistryOrigins([{ path: 'yarn.lock', bytes: Buffer.from(yarn) }]);
  assert.deepEqual([...origins], [['yarn.lock', new Set(['pkg:npm/left-pad@1.3.0'])]]);
  // Both rows are registry packages to the dependency reader; only the proof decides what leaves the machine.
  const packages = [['left-pad', 'pkg:npm/left-pad@1.3.0'], ['@corp/secret', 'pkg:npm/%40corp/secret@1.0.0']]
    .map(([name, id]) => ({ name: name!, id, version: name === 'left-pad' ? '1.3.0' : '1.0.0', source: 'registry' as const, groups: [], line: 1, endLine: 1 }));
  const source: DependencySource = { path: 'yarn.lock', packages, groups: [], licenseKinds: { osi: 0, other: 0, unknown: 2 },
    lockfile: { ecosystem: 'npm', format: 'yarn', roots: [], edges: [], losses: [] } };
  let queried: readonly string[] | undefined;
  await scanAdvisories([source], origins, { lookup: {
    async query(purls) { queried = purls; return new Map(); },
    async record() { throw new Error('No advisory record expected'); },
  } });
  assert.deepEqual(queried, ['pkg:npm/left-pad@1.3.0']);
});

test('the total OSV deadline makes room for each query batch and caps large scans', () => {
  assert.equal(osvScanTimeout(1), 20_000);
  assert.equal(osvScanTimeout(1_000), 20_000);
  assert.equal(osvScanTimeout(1_377), 30_000);
  assert.equal(osvScanTimeout(14_000), 60_000);
});
