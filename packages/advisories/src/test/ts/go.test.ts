import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { digest } from '@repometry/core/internal/model/snapshot.js';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { crc32, deflateRawSync } from 'node:zlib';
import { parse } from '@repometry/lockparse';
import type { Operation } from '@repometry/core';
import type { DependencySource } from '@repometry/core/internal/model/dependency-inventory.js';
import manifest from '../../main/ts/index.js';
import { readCopy, writeCopy } from '../../main/ts/go-cache.js';
import { digest as bytesDigest } from '@repometry/core/internal/inputs.js';
import { GoDatabase, goDatabaseUrl } from '../../main/ts/go-database.js';
import type { GoDatabaseOptions } from '../../main/ts/go-database.js';
import { affects } from '../../main/ts/go-versions.js';
import { compareVersions, parseVersion } from '../../main/ts/semver.js';
import { scanAdvisories } from '../../main/ts/scan.js';
import type { AdvisoryScan } from '../../main/ts/scan.js';
import { zipEntries } from '../../main/ts/zip.js';

const modified = '2026-01-01T12:00:00.000Z';
const exportUrl = goDatabaseUrl;
const minute = 60 * 1000;
const hour = 60 * 60 * 1000;

function zip(files: Readonly<Record<string, string>>, method: 0 | 8 = 8): Buffer {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const packed = method === 8 ? deflateRawSync(data) : data;
    const label = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(label.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc32(data), 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(label.length, 28);
    central.writeUInt32LE(offset, 42);
    parts.push(local, label, packed);
    directory.push(central, label);
    offset += 30 + label.length + packed.length;
  }
  const listing = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(directory.length / 2, 8);
  end.writeUInt16LE(directory.length / 2, 10);
  end.writeUInt32LE(listing.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, listing, end]);
}

type Row = { package: { ecosystem: string; name: string }; ranges?: unknown[]; versions?: string[] };
const semver = (...events: object[]) => ({ type: 'SEMVER', events });
const record = (id: string, affected: Row[], extra: object = {}) => [id + '.json', JSON.stringify({ id, modified, summary: 'Test ' + id, affected, ...extra })] as const;
const go = (name: string, ranges: unknown[], versions?: string[]): Row => ({ package: { ecosystem: 'Go', name }, ranges, ...versions ? { versions } : {} });

/** A small export shaped like OSV's: one hit for cobra's pflag, a fixed yaml advisory, a withdrawn one and a foreign row. */
const database = zip(Object.fromEntries([
  record('GO-2099-0001', [go('github.com/spf13/pflag', [semver({ introduced: '1.0.0' }, { fixed: '1.0.7' })])], { aliases: ['CVE-2099-0001'] }),
  record('GO-2099-0002', [go('gopkg.in/yaml.v3', [semver({ introduced: '0' }, { fixed: '3.0.0-20220521103104-8f96da9f5d5e' })])]),
  record('GHSA-2099-with-draw', [go('github.com/inconshreveable/mousetrap', [semver({ introduced: '0' })])], { withdrawn: modified }),
  record('PYSEC-2099-1', [{ package: { ecosystem: 'PyPI', name: 'github.com/cpuguy83/go-md2man/v2' }, versions: ['2.0.6'] }]),
  record('GO-2099-0003', [go('example.com/odd', [{ type: 'ECOSYSTEM', events: [{ introduced: '0' }, { fixed: '4.072' }] }])]),
]));

const goMod = `module github.com/spf13/cobra

go 1.15

require (
	github.com/cpuguy83/go-md2man/v2 v2.0.6
	github.com/inconshreveable/mousetrap v1.1.0
	github.com/spf13/pflag v1.0.6
	gopkg.in/yaml.v3 v3.0.1
)

require github.com/russross/blackfriday/v2 v2.1.0 // indirect
`;
const hash = 'h1:' + 'A'.repeat(43) + '=';
const goSum = ['github.com/cpuguy83/go-md2man/v2 v2.0.6', 'github.com/inconshreveable/mousetrap v1.1.0', 'github.com/russross/blackfriday/v2 v2.1.0',
  'github.com/spf13/pflag v1.0.6', 'gopkg.in/yaml.v3 v3.0.1'].flatMap(row => [`${row} ${hash}`, `${row}/go.mod ${hash}`]).join('\n') + '\n';

function goSource(text = goMod, path = 'go.mod'): DependencySource {
  const graph = parse({ path, text, manifests: { 'go.sum': goSum } });
  assert.ok(!('error' in graph));
  const packages = graph.packages.map(({ id, name, version, source, groups, line, endLine }) =>
    ({ id, name, version, source, groups, line, endLine }));
  return { path, packages, groups: [], licenseKinds: { osi: 0, other: 0, unknown: packages.length },
    lockfile: { ecosystem: 'go', format: 'go', roots: graph.roots, edges: graph.edges, losses: graph.losses } };
}

const npmSource: DependencySource = { path: 'package-lock.json', groups: [], licenseKinds: { osi: 0, other: 0, unknown: 1 },
  packages: [{ name: 'left-pad', id: 'pkg:npm/left-pad@1.3.0', version: '1.3.0', source: 'registry', groups: [], line: 1, endLine: 1 }],
  lockfile: { ecosystem: 'npm', format: 'npm', roots: [], edges: [], losses: [] } };

async function cache(t: TestContext): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-go-advisories-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

interface Call { readonly url: string; readonly body: string; readonly headers: Headers }

/** Replaces fetch: the Go export answers with `reply`, and the OSV API finds nothing unless `api` says otherwise. */
function network(t: TestContext, reply: (headers: Headers) => Response, api: () => Response = () => Response.json({ results: [{}] })) {
  const calls: Call[] = [];
  t.mock.method(globalThis, 'fetch', async (input: URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({ url: String(input), body: typeof init?.body === 'string' ? init.body : '', headers });
    return String(input).endsWith('.zip') ? reply(headers) : api();
  });
  return calls;
}

const served = (headers: Record<string, string> = { etag: '"one"' }) => () => new Response(database, { headers });

/** A database in `cacheDir` whose download notices go to `notices`. */
function goDatabase(cacheDir: string, options: GoDatabaseOptions = {}, notices: string[] = []): GoDatabase {
  return new GoDatabase({ cacheDir, notify: message => notices.push(message), ...options });
}

test('semantic version precedence covers pre-releases, Go pseudo-versions and +incompatible', () => {
  const ordered = ['0.0.0-20200313102051-9f266ea9e77c', '1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta.2',
    '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0', '1.2.4-0.20210101120000-abcdef123456', '1.2.4', '1.10.0', '2.0.0+incompatible', '10.0.0'];
  const parsed = ordered.map(value => parseVersion(value)!);
  for (let index = 1; index < parsed.length; index++) assert.ok(compareVersions(parsed[index - 1]!, parsed[index]!) < 0, ordered[index]);
  assert.equal(compareVersions(parseVersion('2.0.0+incompatible')!, parseVersion('2.0.0')!), 0);
  for (const value of ['0.46', '4.072', '9.6.0b1', '19.03.0', '1.0.0-01', 'v1.0.0']) assert.equal(parseVersion(value), undefined, value);
});

test('ranges follow the OSV event walk, in any order, across several ranges and an explicit versions list', () => {
  const row = (ranges: unknown[], versions?: string[]) => go('m', ranges, versions);
  const fixed = row([semver({ fixed: '1.2.0' }, { introduced: '1.0.0' })]);
  assert.deepEqual(['0.9.0', '1.0.0', '1.1.9', '1.2.0'].map(version => affects(fixed, version)), [false, true, true, false]);
  const last = row([semver({ introduced: '0' }, { last_affected: '1.1.0' })]);
  assert.deepEqual(['1.1.0', '1.1.1-0.20200101000000-abcdef', '1.1.1'].map(version => affects(last, version)), [true, false, false]);
  const limited = row([semver({ introduced: '1.0.0' }, { limit: '1.5.0' })]);
  assert.deepEqual(['1.4.0', '1.5.0', '2.0.0'].map(version => affects(limited, version)), [true, false, false]);
  assert.equal(affects(row([semver({ introduced: '1.0.0' }, { limit: '*' })]), '9.0.0'), true);
  const several = row([semver({ introduced: '0' }, { fixed: '1.0.0' }), { type: 'ECOSYSTEM', events: [{ introduced: '2.0.0' }, { fixed: '2.1.0' }] }]);
  assert.deepEqual(['0.5.0', '1.5.0', '2.0.5', '2.1.0'].map(version => affects(several, version)), [true, false, true, false]);
  const reopened = row([semver({ introduced: '0' }, { fixed: '1.0.0' }, { introduced: '1.1.0' }, { fixed: '1.2.0' })]);
  assert.deepEqual(['1.0.5', '1.1.5'].map(version => affects(reopened, version)), [false, true]);
  assert.equal(affects(row([], ['1.0.0', '1.0.1']), '1.0.1'), true);
  assert.equal(affects(row([], ['1.0.0']), '1.0.2'), false);
  assert.equal(affects(row([semver({ introduced: '2.0.0' })], ['1.0.0']), '1.0.0'), true);
  assert.equal(affects(row([semver({ introduced: '2.0.0' }, { fixed: '2.0.0+incompatible' })]), '2.0.0+incompatible'), false);
});

test('a range with a bound that is not a semantic version decides nothing', () => {
  for (const bound of ['0.46', '4.072', '9.6.0b1', '19.03.0']) {
    assert.equal(affects(go('m', [semver({ introduced: '0' }, { fixed: bound })]), '5.0.0'), undefined, bound);
  }
  // A readable range that matches still counts; one that cannot be read is never taken as clean.
  assert.equal(affects(go('m', [semver({ introduced: '0' }, { fixed: '0.46' }), semver({ introduced: '1.0.0' })]), '1.2.0'), true);
  assert.equal(affects(go('m', [{ type: 'GIT', events: [{ introduced: '0' }] }]), '1.0.0'), undefined);
  assert.equal(affects({ package: { ecosystem: 'Go', name: 'm' } }, '1.0.0'), undefined);
  assert.equal(affects(go('m', [semver({ introduced: '0' })]), 'not-a-version'), undefined);
});

test('the zip reader reads stored and deflated entries and rejects oversized or corrupt files', () => {
  const files = { 'a.json': '{"a":1}', 'b.json': 'x'.repeat(5000), 'empty.json': '' };
  for (const method of [0, 8] as const) {
    const entries = zipEntries(zip(files, method), 1 << 20, () => true);
    assert.deepEqual(Object.fromEntries(entries.map(entry => [entry.name, entry.read().toString()])), files);
  }
  const bytes = zip(files);
  assert.deepEqual(zipEntries(bytes, 1 << 20, name => name.startsWith('a')).map(({ name }) => name), ['a.json']);
  assert.throws(() => zipEntries(bytes, 4000, () => true), /exceed the limit/);
  assert.equal(zipEntries(bytes, 10, name => name === 'a.json').length, 1);
  const corrupt = Buffer.from(bytes);
  corrupt[40] = corrupt[40]! ^ 0xff;
  assert.throws(() => zipEntries(corrupt, 1 << 20, () => true).forEach(entry => entry.read()), /Invalid zip file/);
  assert.throws(() => zipEntries(bytes.subarray(0, bytes.length - 30), 1 << 20, () => true), /Invalid zip file/);
  assert.throws(() => zipEntries(Buffer.from('not a zip at all, just text'), 1 << 20, () => true), /Invalid zip file/);
});

test('cobra gets checked against a local Go database with one hit, and its module paths are never sent', async t => {
  const calls = network(t, served());
  const checked = await scanAdvisories([npmSource, goSource()], new Map(),
    { database: goDatabase(await cache(t), { version: '1.0.0' }) });
  assert.equal(checked.result.state, 'checked');
  assert.equal(checked.result.unchecked, 0);
  assert.equal(checked.diagnostic, undefined);
  assert.ok(checked.result.state === 'checked');
  assert.deepEqual(checked.result.links, [{ source: 1, package: 'pkg:golang/github.com/spf13/pflag@v1.0.6', ids: ['GO-2099-0001'] }]);
  assert.deepEqual(checked.findings.map(({ path, anchor, line, message }) => ({ path, anchor, line, message })), [{
    path: 'go.mod', anchor: 'CVE-2099-0001', line: 8,
    message: 'github.com/spf13/pflag v1.0.6 is affected by CVE-2099-0001: Test GO-2099-0001. Fixed in 1.0.7.',
  }]);
  assert.deepEqual(checked.records.map(({ id, affected }) => ({ id, affected })),
    [{ id: 'GO-2099-0001', affected: [{ purl: 'pkg:golang/github.com/spf13/pflag', fixed: ['1.0.7'] }] }]);
  assert.deepEqual(calls.map(({ url }) => url), ['https://api.osv.dev/v1/querybatch', exportUrl]);
  const sent = calls.map(({ url, body, headers }) => url + body + JSON.stringify([...headers])).join('\n');
  for (const { name } of goSource().packages) assert.ok(!sent.includes(name), name);
  assert.ok(!sent.includes('cobra'));
  assert.equal(calls[1]!.body, '');
  assert.deepEqual(JSON.parse(calls[0]!.body), { queries: [{ package: { purl: 'pkg:npm/left-pad@1.3.0' } }] });
});

test('a local replace is skipped and an unreadable advisory bound leaves its module unchecked', async t => {
  network(t, served());
  const text = goMod.replace('gopkg.in/yaml.v3 v3.0.1', 'gopkg.in/yaml.v3 v3.0.1\n\texample.com/odd v1.0.0\n\texample.com/local v1.0.0')
    + 'replace example.com/local => ../local\n';
  const checked = await scanAdvisories([goSource(text)], new Map(),
    { database: goDatabase(await cache(t)) });
  assert.ok(checked.result.state === 'checked');
  assert.equal(checked.result.unchecked, 2);
  assert.deepEqual(checked.result.links.map(({ ids }) => ids), [['GO-2099-0001']]);
});

test('the Go database is reused for maxAgeMinutes, revalidated with its ETag, and not used once expired and unrefreshed', async t => {
  const root = await cache(t);
  let now = Date.parse(modified);
  let reply: (headers: Headers) => Response = served({ etag: '"one"', 'cache-control': 'no-store' });
  const calls = network(t, headers => reply(headers));
  const notices: string[] = [];
  const scan = () => scanAdvisories([goSource()], new Map(), { database: goDatabase(root, { now: () => now }, notices) });
  assert.equal((await scan()).result.state, 'checked');
  assert.deepEqual(await readdir(join(root, 'Go')), ['all.json', 'all.zip']);
  // The server's Cache-Control does not decide freshness: the default 60 minutes do.
  now += 30 * minute;
  assert.equal((await scan()).result.state, 'checked');
  assert.equal(calls.length, 1);
  now += hour;
  reply = headers => {
    assert.equal(headers.get('if-none-match'), '"one"');
    return new Response(null, { status: 304, headers: { 'cache-control': 'max-age=86400' } });
  };
  assert.deepEqual((await scan()).findings.length, 1);
  assert.equal(calls.length, 2);
  assert.equal(JSON.parse(await readFile(join(root, 'Go', 'all.json'), 'utf8')).fetchedAt, new Date(now).toISOString());
  now += 30 * minute;
  await scan();
  assert.equal(calls.length, 2);
  now += 2 * hour;
  reply = () => { throw new TypeError('fetch failed'); };
  assert.deepEqual((await scan()).result, { source: 'osv.dev', state: 'not-checked', unchecked: 5, reason: 'Could not download OSV\'s Go database' });
  // One instance keeps its index in memory, so a range of commits reads the export once.
  const session = goDatabase(root, { now: () => now }, notices);
  reply = served();
  await session.index(AbortSignal.timeout(3000));
  now += 2 * hour;
  await session.index(AbortSignal.timeout(3000));
  assert.equal(calls.length, 4);
  assert.deepEqual(notices, ['Downloading OSV\'s Go database from osv-vulnerabilities.storage.googleapis.com',
    'Downloading OSV\'s Go database from osv-vulnerabilities.storage.googleapis.com']);
});

test('maxAgeMinutes 0 sends a conditional request on every run, and N reuses a copy within N minutes', async t => {
  const root = await cache(t);
  let now = Date.parse(modified);
  const conditional: (string | null)[] = [];
  const calls = network(t, headers => {
    conditional.push(headers.get('if-none-match'));
    return headers.has('if-none-match') ? new Response(null, { status: 304 }) : served()();
  });
  const notices: string[] = [];
  const run = (maxAgeMinutes: number) => goDatabase(root, { maxAgeMinutes, now: () => now }, notices).index(AbortSignal.timeout(3000));
  await run(0);
  await run(0);
  await run(0);
  assert.equal(calls.length, 3);
  assert.deepEqual(conditional, [null, '"one"', '"one"']);
  await run(5);
  now += 4 * minute;
  await run(5);
  assert.equal(calls.length, 3);
  now += 2 * minute;
  await run(5);
  assert.equal(calls.length, 4);
  assert.equal(notices.length, 1);
});

test('the download is announced once with its size, and not on a cache hit or a 304', async t => {
  const root = await cache(t);
  let reply: (headers: Headers) => Response = served({ etag: '"one"', 'content-length': '13208374' });
  network(t, headers => reply(headers));
  const notices: string[] = [];
  const run = (maxAgeMinutes?: number) => goDatabase(root, maxAgeMinutes === undefined ? {} : { maxAgeMinutes }, notices)
    .index(AbortSignal.timeout(3000));
  await run();
  await run();
  reply = () => new Response(null, { status: 304 });
  await run(0);
  assert.deepEqual(notices, ['Downloading OSV\'s Go database from osv-vulnerabilities.storage.googleapis.com (13.2 MB)']);
  const printed: string[] = [];
  t.mock.method(process.stderr, 'write', (chunk: string) => { printed.push(chunk); return true; });
  reply = served();
  await new GoDatabase({ cacheDir: await cache(t) }).index(AbortSignal.timeout(3000));
  t.mock.restoreAll();
  assert.deepEqual(printed, ['Downloading OSV\'s Go database from osv-vulnerabilities.storage.googleapis.com\n']);
});

test('Go database failures carry their own reasons', async t => {
  const root = await cache(t);
  let reply: () => Response = () => new Response('missing', { status: 404 });
  network(t, () => reply());
  let maxSizeMiB = 64;
  const reason = async () => {
    const { result } = await scanAdvisories([goSource()], new Map(), { database: goDatabase(root, { maxSizeMiB }) });
    return result.state === 'not-checked' ? result.reason : undefined;
  };
  assert.equal(await reason(), 'OSV\'s Go database returned HTTP 404');
  reply = () => new Response(Buffer.from('not a zip'));
  assert.equal(await reason(), 'OSV returned an invalid Go database');
  reply = () => new Response(zip({ 'GO-1.json': '{"id":"GO-1"}' }));
  assert.equal(await reason(), 'OSV returned an invalid Go database');
  const chunk = new Uint8Array(1024 * 1024);
  reply = () => new Response(new ReadableStream({ pull(controller) { controller.enqueue(chunk); } }));
  assert.equal(await reason(), 'OSV\'s Go database exceeds 64 MiB');
  maxSizeMiB = 2;
  assert.equal(await reason(), 'OSV\'s Go database exceeds 2 MiB');
  reply = () => new Response(Buffer.alloc(2 * 1024 * 1024));
  assert.equal(await reason(), 'OSV returned an invalid Go database');
  assert.deepEqual(await readdir(root), []);
});

test('with goDatabase.url, the Go database comes from that URL and is cached apart', async t => {
  const root = await cache(t);
  const paths: string[] = [];
  const http = createServer((request, response) => {
    paths.push(request.url!);
    response.writeHead(200, { 'content-length': database.length }).end(database);
  });
  http.listen(0, '127.0.0.1');
  t.after(() => { http.closeAllConnections(); http.close(); });
  await once(http, 'listening');
  const address = http.address();
  assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}/osv/go.zip`;
  const notices: string[] = [];
  const checked = await scanAdvisories([goSource()], new Map(), { database: goDatabase(root, { url }, notices) });
  assert.equal(checked.findings.length, 1);
  assert.deepEqual(paths, ['/osv/go.zip']);
  assert.deepEqual(await readdir(join(root, 'mirrors', digest(url), 'Go')), ['all.json', 'all.zip']);
  assert.deepEqual(notices, [`Downloading OSV's Go database from 127.0.0.1:${address.port} (0.0 MB)`]);
  for (const bad of ['http://mirror.example/go.zip', 'https://user:secret@mirror.example/go.zip', 'https://mirror.example/go.zip?token=1', 'go.zip']) {
    assert.throws(() => new GoDatabase({ url: bad }), /Expected an HTTPS URL for OSV's Go database/, bad);
  }
});

test('when one part fails, the other is still reported and the failed part counts as unchecked', async t => {
  const root = await cache(t);
  let goFails = false;
  network(t, () => goFails ? new Response(null, { status: 503 }) : new Response(database), () => new Response(null, { status: 502 }));
  const scan = () => scanAdvisories([npmSource, goSource()], new Map(), { database: goDatabase(root) });
  const apiDown = await scan();
  assert.ok(apiDown.result.state === 'checked');
  assert.equal(apiDown.result.unchecked, 1);
  assert.equal(apiDown.findings.length, 1);
  assert.equal(apiDown.diagnostic, 'Advisories not checked for 1 dependency: OSV returned HTTP 502');
  goFails = true;
  await rm(root, { recursive: true, force: true });
  t.mock.restoreAll();
  network(t, () => new Response(null, { status: 503 }));
  const goDown = await scan();
  assert.ok(goDown.result.state === 'checked');
  assert.equal(goDown.result.unchecked, 5);
  assert.deepEqual(goDown.result.links, []);
  assert.equal(goDown.diagnostic, 'Advisories not checked for 5 dependencies: OSV\'s Go database returned HTTP 503');
  t.mock.restoreAll();
  network(t, () => new Response(null, { status: 503 }), () => new Response(null, { status: 502 }));
  const allDown = await scan();
  assert.deepEqual(allDown.result, { source: 'osv.dev', state: 'not-checked', unchecked: 6, reason: 'OSV returned HTTP 502' });
  assert.equal(allDown.failed, true);
  assert.equal(allDown.diagnostic, undefined);
});

const query = async (options: Parameters<typeof manifest.create>[0], root: string) => {
  const created = await manifest.create(options, { root, matchesPath: () => true, repometryVersion: '1.0.0' } as never);
  return (created.operations as readonly Operation[]).find(({ id }) => id === 'query')!;
};

test('the plugin prints the partial failure as a diagnostic and keeps the Go cache under REPOMETRY_CACHE_DIR by default', async t => {
  const root = await cache(t);
  const previous = process.env.REPOMETRY_CACHE_DIR;
  process.env.REPOMETRY_CACHE_DIR = root;
  t.after(() => { if (previous === undefined) delete process.env.REPOMETRY_CACHE_DIR; else process.env.REPOMETRY_CACHE_DIR = previous; });
  const calls = network(t, served(), () => new Response(null, { status: 502 }));
  const printed: string[] = [];
  t.mock.method(process.stderr, 'write', (chunk: string) => { printed.push(chunk); return true; });
  const operation = await query(undefined, root);
  const diagnostics: string[] = [];
  const inputs = { dependencies: [npmSource, goSource()], lockfiles: [] } as Record<string, unknown>;
  const scanned = await operation.execute({ read: <T>(port: string) => inputs[port] as T, emitDiagnostic: message => diagnostics.push(message) }) as AdvisoryScan;
  t.mock.restoreAll();
  assert.equal(operation.output.accepts(scanned), true);
  assert.equal(scanned.result.state, 'checked');
  assert.deepEqual(diagnostics, ['Advisories not checked for 1 dependency: OSV returned HTTP 502']);
  assert.deepEqual(calls.map(({ url }) => url).sort(), ['https://api.osv.dev/v1/querybatch', exportUrl]);
  assert.deepEqual(await readdir(join(root, 'advisories', 'Go')), ['all.json', 'all.zip']);
  assert.deepEqual(printed, ['Downloading OSV\'s Go database from osv-vulnerabilities.storage.googleapis.com\n']);
});

test('goDatabase options set the zip URL apart from baseUrl and resolve a relative cacheDir against the repository', async t => {
  const root = await cache(t);
  const calls = network(t, served());
  t.mock.method(process.stderr, 'write', () => true);
  const url = 'https://zips.example/osv/go.zip';
  const operation = await query({ baseUrl: 'https://mirror.example/osv', goDatabase: { url, cacheDir: 'cache/advisories', maxAgeMinutes: 0 } }, root);
  const inputs = { dependencies: [npmSource, goSource()], lockfiles: [] } as Record<string, unknown>;
  const scanned = await operation.execute({ read: <T>(port: string) => inputs[port] as T }) as AdvisoryScan;
  assert.equal(scanned.findings.length, 1);
  assert.deepEqual(calls.map(({ url }) => url).sort(), ['https://mirror.example/osv/v1/querybatch', url]);
  assert.deepEqual(await readdir(join(root, 'cache', 'advisories', 'mirrors', digest(url), 'Go')), ['all.json', 'all.zip']);
});

test('the options schema describes goDatabase with four keys and nothing else', () => {
  const schema = manifest.optionsSchema as { additionalProperties: boolean; properties: Record<string, Record<string, unknown>> };
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(Object.keys(schema.properties), ['groups', 'baseUrl', 'goDatabase']);
  assert.deepEqual(schema.properties.goDatabase, {
    type: 'object', additionalProperties: false,
    properties: {
      url: { type: 'string', pattern: '^https?://[^/?#]+' }, cacheDir: { type: 'string', minLength: 1 },
      maxAgeMinutes: { type: 'integer', minimum: 0 }, maxSizeMiB: { type: 'integer', minimum: 1, maximum: 1024 },
    },
  });
});

const copyOf = (bytes: string) => ({ meta: { digest: bytesDigest(Buffer.from(bytes)), fetchedAt: '2026-01-01T00:00:00.000Z', etag: '"e1"' }, bytes: Buffer.from(bytes) });

test('the Go export cache reads back a copy it wrote and ignores one whose bytes or metadata changed', async t => {
  const directory = join(await cache(t), 'Go');
  const copy = copyOf('zip bytes');
  await writeCopy(directory, copy, true);
  assert.deepEqual(await readCopy(directory), copy);
  await writeFile(join(directory, 'all.zip'), 'tampered');
  assert.equal(await readCopy(directory), undefined);
  await writeFile(join(directory, 'all.zip'), copy.bytes);
  await writeFile(join(directory, 'all.json'), JSON.stringify({ ...copy.meta, fetchedAt: 'never' }));
  assert.equal(await readCopy(directory), undefined);
  await writeFile(join(directory, 'all.json'), JSON.stringify({ ...copy.meta, etag: 5 }));
  assert.equal(await readCopy(directory), undefined);
});

test('the Go export cache keeps the stored bytes when only the metadata changed', async t => {
  const directory = join(await cache(t), 'Go');
  await writeCopy(directory, copyOf('first'), true);
  const revalidated = { ...copyOf('first'), meta: { ...copyOf('first').meta, fetchedAt: '2026-02-01T00:00:00.000Z' } };
  await writeCopy(directory, revalidated, false);
  assert.equal((await readCopy(directory))?.meta.fetchedAt, '2026-02-01T00:00:00.000Z');
  assert.deepEqual(await readdir(directory), ['all.json', 'all.zip']);
});

test('the Go export cache survives a directory it cannot write and leaves no temporary file behind', async t => {
  const root = await cache(t);
  const blocked = join(root, 'file');
  await writeFile(blocked, 'a file where a directory should be');
  await assert.doesNotReject(writeCopy(join(blocked, 'Go'), copyOf('x'), true));
  assert.equal(await readCopy(join(blocked, 'Go')), undefined);
  const occupied = join(root, 'occupied');
  await mkdir(join(occupied, 'all.zip'), { recursive: true });
  await assert.doesNotReject(writeCopy(occupied, copyOf('x'), true));
  assert.deepEqual(await readdir(occupied), ['all.zip']);
  assert.equal(await readCopy(occupied), undefined);
});
