import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { registryRecordPath } from '@repometry/core/internal/model/dependency-registry.js';
import type { RegistryEcosystem } from '@repometry/core/internal/model/dependency-registry.js';
import { MetadataCache, notFoundLifetime } from '../../main/ts/cache.js';
import { registryGet } from '../../main/ts/http.js';
import type { Get } from '../../main/ts/http.js';
import { fetchMetadata, RegistrySession } from '../../main/ts/lookup.js';
import { expandComposer, goEscape, resolvers } from '../../main/ts/resolvers.js';
import { scanRegistries } from '../../main/ts/scan.js';

const fixtures = new URL('../../../../src/test/fixtures/', import.meta.url);
const fixture = (name: string) => readFile(new URL(name, fixtures), 'utf8');

/** A registry that serves fixtures by URL and records what was asked. */
function served(documents: Readonly<Record<string, string | undefined>>) {
  const asked: string[] = [];
  const get: Get = async (url, format) => {
    asked.push(url);
    if (!Object.hasOwn(documents, url)) throw new Error('Unexpected request ' + url);
    const name = documents[url];
    if (name === undefined) return undefined;
    const text = await fixture(name);
    return format === 'text' ? text : JSON.parse(text);
  };
  return { get, asked };
}

async function resolve(ecosystem: RegistryEcosystem, name: string, version: string, documents: Readonly<Record<string, string | undefined>>, id = '') {
  const { get, asked } = served(documents);
  const metadata = await fetchMetadata(resolvers[ecosystem], { name, version, id }, get);
  assert.deepEqual(asked, Object.keys(documents));
  return metadata;
}

test('npm takes the license and the author, or else the maintainers, and has no per-version date', async () => {
  assert.deepEqual(await resolve('npm', 'left-pad', '1.3.0', { 'https://registry.npmjs.org/left-pad/1.3.0': 'npm-left-pad.json' }),
    { license: 'WTFPL', authors: ['azer'] });
  assert.deepEqual(await resolve('npm', '@babel/core', '7.24.0', { 'https://registry.npmjs.org/@babel%2Fcore/7.24.0': 'npm-babel-core.json' }),
    { license: 'MIT', authors: ['The Babel Team'] });
});

test('PyPI prefers the license expression, then a short license, then classifiers, and takes the first upload', async () => {
  assert.deepEqual(await resolve('pypi', 'requests', '2.31.0', { 'https://pypi.org/pypi/requests/2.31.0/json': 'pypi-requests.json' }),
    { license: 'Apache 2.0', authors: ['Kenneth Reitz'], publishedAt: '2023-05-22T15:12:42.313Z' });
  // attrs declares neither a license field nor an author: the classifier, as SPDX, and the name in the author email remain.
  assert.deepEqual(await resolve('pypi', 'attrs', '24.2.0', { 'https://pypi.org/pypi/attrs/24.2.0/json': 'pypi-attrs.json' }),
    { license: 'MIT', authors: ['Hynek Schlawack'], publishedAt: '2024-08-06T14:37:36.958Z' });
});

test('registries map known license names to SPDX, and keep a list as declared when one name is unknown', () => {
  const pypi = (info: Record<string, unknown>) => resolvers.pypi.extract({ info }, { name: 'a', version: '1', id: '' })?.license;
  const classifier = (name: string) => 'License :: OSI Approved :: ' + name;
  assert.equal(pypi({ license: 'MIT License' }), 'MIT');
  assert.equal(pypi({ classifiers: [classifier('MIT License'), classifier('GNU General Public License v2 or later (GPLv2+)')] }),
    'GPL-2.0-or-later AND MIT');
  assert.equal(pypi({ classifiers: [classifier('MIT License'), classifier('Apache Software License')] }),
    '(Apache Software License) AND (MIT License)');
  const gems = resolvers.rubygems.extract({ licenses: ['Apache License 2.0', 'MIT'] }, { name: 'a', version: '1', id: '' });
  assert.equal(gems?.license, 'Apache-2.0 AND MIT');
  const cpan = (license: string[]) => resolvers.cpan.extract({ release: { license } }, { name: 'a', version: '1', id: '' })?.license;
  assert.equal(cpan(['perl_5']), 'Artistic-1.0-Perl OR GPL-1.0-or-later');
  assert.equal(cpan(['apache_2_0', 'mit']), 'Apache-2.0 AND mit');
  assert.equal(cpan(['bsd', 'open_source']), 'bsd AND open_source');
  // CPAN strings mean nothing elsewhere.
  assert.equal(resolvers.npm.extract({ license: 'bsd' }, { name: 'a', version: '1', id: '' })?.license, 'bsd');
});

test('crates.io, RubyGems, Pub, the Go proxy and CRAN read one document each', async () => {
  assert.deepEqual(await resolve('cargo', 'serde', '1.0.200', { 'https://crates.io/api/v1/crates/serde/1.0.200': 'cargo-serde.json' }),
    { license: 'MIT OR Apache-2.0', authors: ['David Tolnay'], publishedAt: '2024-05-01T16:00:47.131Z' });
  assert.deepEqual(await resolve('rubygems', 'rake', '13.0.6', { 'https://rubygems.org/api/v2/rubygems/rake/versions/13.0.6.json': 'rubygems-rake.json' }),
    { license: 'MIT', authors: ['Hiroshi SHIBATA', 'Eric Hodel', 'Jim Weirich'], publishedAt: '2021-07-09T02:52:07.753Z' });
  // Pub publishes no license.
  assert.deepEqual(await resolve('pub', 'http', '1.2.0', { 'https://pub.dev/api/packages/http/versions/1.2.0': 'pub-http.json' }),
    { publishedAt: '2024-01-16T22:46:38.816Z' });
  assert.equal(goEscape('github.com/BurntSushi/toml'), 'github.com/!burnt!sushi/toml');
  assert.deepEqual(await resolve('go', 'github.com/BurntSushi/toml', 'v1.3.2',
    { 'https://proxy.golang.org/github.com/!burnt!sushi/toml/@v/v1.3.2.info': 'go-toml.json' }), { publishedAt: '2023-06-08T06:14:45.000Z' });
  assert.deepEqual(await resolve('cran', 'jsonlite', '1.8.8', { 'https://crandb.r-pkg.org/jsonlite/1.8.8': 'cran-jsonlite.json' }),
    { license: 'MIT + file LICENSE', authors: ['Jeroen Ooms', 'Duncan Temple Lang', 'Lloyd Hilaiel'], publishedAt: '2023-12-04T15:20:02.000Z' });
});

test('NuGet follows the registration leaf to its catalog entry on the same origin', async () => {
  const leaf = 'https://api.nuget.org/v3/registration5-semver1/newtonsoft.json/13.0.3.json';
  const catalog = 'https://api.nuget.org/v3/catalog0/data/2023.03.08.07.46.17/newtonsoft.json.13.0.3.json';
  assert.deepEqual(await resolve('nuget', 'Newtonsoft.Json', '13.0.3', { [leaf]: 'nuget-newtonsoft-leaf.json', [catalog]: 'nuget-newtonsoft-catalog.json' }),
    { license: 'MIT', authors: ['James Newton-King'], publishedAt: '2023-03-08T07:42:54.647Z' });
  const elsewhere: Get = async url => url === leaf ? { catalogEntry: 'https://catalog.example/entry.json' } : assert.fail('Followed another origin');
  await assert.rejects(fetchMetadata(resolvers.nuget, { name: 'Newtonsoft.Json', version: '13.0.3', id: '' }, elsewhere), /api\.nuget\.org returned malformed data/);
});

test('Packagist expands the minified version list, carrying unchanged fields and dropping unset ones', async () => {
  const url = 'https://repo.packagist.org/p2/monolog/monolog.json';
  assert.deepEqual(await resolve('composer', 'monolog/monolog', '3.12.0', { [url]: 'packagist-monolog.json' }),
    { license: 'MIT', authors: ['Jordi Boggiano'], publishedAt: '2026-09-09T08:34:20.000Z' });
  assert.deepEqual(await resolve('composer', 'monolog/monolog', '1.0.0', { [url]: 'packagist-monolog.json' }),
    { authors: ['Jordi Boggiano'], publishedAt: '2011-07-01T19:29:40.000Z' });
  assert.equal(await resolve('composer', 'monolog/monolog', '9.9.9', { [url]: 'packagist-monolog.json' }), undefined);
  assert.deepEqual(expandComposer([{ a: 1, b: 2 }, { b: '__unset', c: 3 }, {}]), [{ a: 1, b: 2 }, { a: 1, c: 3 }, { a: 1, c: 3 }]);
});

test('Hex reads the licenses and the release date from the package document', async () => {
  const url = 'https://hex.pm/api/packages/jason';
  assert.deepEqual(await resolve('hex', 'jason', '1.4.1', { [url]: 'hex-jason.json' }),
    { license: 'Apache-2.0', authors: ['michalmuskala'], publishedAt: '2023-07-07T09:28:26.799Z' });
  assert.equal(await resolve('hex', 'jason', '0.0.1', { [url]: 'hex-jason.json' }), undefined);
});

test('Maven reads licenses and developers from the POM text, without following its parent', async () => {
  const junit = 'https://repo1.maven.org/maven2/junit/junit/4.13.2/junit-4.13.2.pom';
  assert.deepEqual(await resolve('maven', 'junit:junit', '4.13.2', { [junit]: 'maven-junit.pom' }),
    { license: 'EPL-1.0', authors: ['David Saff', 'Kevin Cooney', 'Stefan Birkner', 'Marc Philipp'] });
  // Guava inherits its license from a parent POM, so its own POM yields nothing.
  const guava = 'https://repo1.maven.org/maven2/com/google/guava/guava/33.0.0-jre/guava-33.0.0-jre.pom';
  assert.deepEqual(await resolve('maven', 'com.google.guava:guava', '33.0.0-jre', { [guava]: 'maven-guava.pom' }), {});
  const broken: Get = async () => '<project><licenses><license><name>MIT</name></license></project>';
  await assert.rejects(fetchMetadata(resolvers.maven, { name: 'a:b', version: '1', id: '' }, broken), /repo1\.maven\.org returned malformed data/);
  const dual: Get = async () => `<?xml version="1.0"?><!-- comment --><project><licenses>
    <license><name>Apache License, Version 2.0</name></license><license><name><![CDATA[MIT]]></name></license></licenses></project>`;
  assert.deepEqual(await fetchMetadata(resolvers.maven, { name: 'a:b', version: '1', id: '' }, dual),
    { license: 'Apache-2.0 OR MIT' });
  // A license URL identifies the license alone; a name and a URL that disagree, or an unknown name, keep the list as declared.
  const pom = (licenses: string) => async () => `<project><licenses>${licenses}</licenses></project>`;
  assert.deepEqual(await fetchMetadata(resolvers.maven, { name: 'a:b', version: '1', id: '' },
    pom('<license><url>https://www.apache.org/licenses/LICENSE-2.0.txt</url></license>')), { license: 'Apache-2.0' });
  assert.deepEqual(await fetchMetadata(resolvers.maven, { name: 'a:b', version: '1', id: '' },
    pom('<license><name>MIT</name><url>https://www.apache.org/licenses/LICENSE-2.0</url></license><license><name>Apache 2</name></license>')),
    { license: 'MIT OR (Apache 2)' });
});

test('CPAN names a release by the author the snapshot records', async () => {
  assert.deepEqual(await resolve('cpan', 'Moose', '2.2207', { 'https://fastapi.metacpan.org/v1/release/ETHER/Moose-2.2207': 'cpan-moose.json' },
    'pkg:cpan/Moose@2.2207?author=ETHER'), { license: 'Artistic-1.0-Perl OR GPL-1.0-or-later', authors: ['Stevan Little', 'Dave Rolsky', 'Jesse Luehrs'],
    publishedAt: '2024-01-21T01:10:45.000Z' });
  assert.equal(resolvers.cpan.url({ name: 'Moose', version: '2.2207', id: 'pkg:cpan/Moose@2.2207' }), undefined);
});

test('an unknown version is undefined and a malformed document is an error', async () => {
  assert.equal(await resolve('cargo', 'serde', '0.0.0', { 'https://crates.io/api/v1/crates/serde/0.0.0': undefined }), undefined);
  for (const body of [[], 'text', null]) {
    await assert.rejects(fetchMetadata(resolvers.cargo, { name: 'serde', version: '1.0.0', id: '' }, async () => body), /crates\.io returned malformed data/);
  }
});

function respond(t: TestContext, reply: (url: URL, init: RequestInit) => Response | Promise<Response>) {
  const requests: { url: string; agent: string | null }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    init.signal?.throwIfAborted();
    requests.push({ url: url.href, agent: new Headers(init.headers).get('user-agent') });
    return reply(url, init);
  });
  return requests;
}

test('the client sends a generic User-Agent, retries once, and reads 404 as not found', async t => {
  let calls = 0;
  const requests = respond(t, url => {
    calls++;
    if (url.pathname === '/missing') return new Response('Not Found', { status: 404 });
    if (url.pathname === '/flaky' && calls === 1) return new Response('', { status: 503 });
    if (url.pathname === '/broken') return new Response('{"oops"');
    if (url.pathname === '/down') return new Response('', { status: 500 });
    if (url.pathname === '/moved') return new Response(null, { status: 301, headers: { location: '/flaky' } });
    if (url.pathname === '/away') return new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/' } });
    return Response.json({ ok: true });
  });
  const get = registryGet(AbortSignal.timeout(5000));
  assert.deepEqual(await get('https://registry.example/flaky', 'json'), { ok: true });
  assert.equal(calls, 2);
  assert.ok(requests.every(({ agent }) => agent === 'repometry'));
  assert.equal(await get('https://registry.example/missing', 'json'), undefined);
  await assert.rejects(get('https://registry.example/broken', 'json'), /registry\.example returned malformed data/);
  await assert.rejects(get('https://registry.example/down', 'json'), /registry\.example returned HTTP 500/);
  assert.equal(requests.filter(({ url }) => url.endsWith('/down')).length, 2, 'one retry, no more');
  assert.deepEqual(await get('https://registry.example/moved', 'json'), { ok: true });
  await assert.rejects(get('https://registry.example/away', 'json'), /redirected to another host/);
});

test('a request past its timeout and a request past the budget fail with their reason', async t => {
  respond(t, (_url, init) => new Promise((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
  }));
  await assert.rejects(registryGet(AbortSignal.timeout(5000), 20)('https://registry.example/slow', 'json'),
    /registry\.example did not answer within 0\.02 s/);
  await assert.rejects(registryGet(AbortSignal.timeout(20), 5000)('https://registry.example/slow', 'json'), /Registry time budget ran out/);
});

test('record paths keep case apart, encode scopes and refuse dot segments', () => {
  assert.equal(registryRecordPath('npm', '@babel/core', '7.24.0'), 'npm/%40babel%2Fcore/7.24.0.json');
  assert.equal(registryRecordPath('nuget', 'Newtonsoft.Json', '13.0.3'), 'nuget/!newtonsoft.!json/13.0.3.json');
  assert.equal(registryRecordPath('maven', 'junit:junit', '4.13.2'), 'maven/junit%3Ajunit/4.13.2.json');
  assert.equal(registryRecordPath('npm', '..', '1.0.0'), undefined);
  assert.equal(registryRecordPath('npm', 'name', '.'), undefined);
  assert.equal(registryRecordPath('npm', 'a'.repeat(201), '1.0.0'), undefined);
});

test('the machine cache keeps records, expires not-found answers after a day, and ignores corrupt files', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-registry-cache-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const key = { ecosystem: 'npm', name: 'left-pad', version: '1.3.0' } as const;
  const record = { ...key, license: 'WTFPL', fetchedAt: '2026-01-01T00:00:00.000Z' };
  const cache = new MetadataCache(directory);
  const now = Date.parse('2026-01-01T00:00:00.000Z');
  await cache.write(record);
  assert.deepEqual(await cache.read(key, now + 365 * notFoundLifetime), { record });
  const missing = { ...key, version: '9.9.9' };
  await cache.write({ ...missing, fetchedAt: record.fetchedAt, notFound: true });
  assert.deepEqual(await cache.read(missing, now + notFoundLifetime - 1), { notFound: true });
  assert.equal(await cache.read(missing, now + notFoundLifetime), undefined);
  assert.deepEqual(await readdir(join(directory, 'npm', 'left-pad')), ['1.3.0.json', '9.9.9.json']);
  for (const corrupt of ['{', JSON.stringify({ ...record, name: 'other' }), JSON.stringify({ ...record, fetchedAt: 'yesterday' })]) {
    await writeFile(join(directory, 'npm', 'left-pad', '1.3.0.json'), corrupt);
    assert.equal(await cache.read(key, now), undefined);
  }
  await new MetadataCache(join(directory, 'npm', 'left-pad', '1.3.0.json')).write(record);
});

test('a session shares answers in flight, keeps none of its failures, and refetches a corrupt cache file', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-registry-session-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const session = new RegistrySession(() => directory);
  const coordinate = { name: 'serde', version: '1.0.200', id: 'pkg:cargo/serde@1.0.200' };
  const key = { ecosystem: 'cargo', name: 'serde', version: '1.0.200', coordinate } as const;
  let requests = 0;
  let fail = true;
  const get: Get = async () => {
    requests++;
    if (fail) throw new Error('crates.io returned HTTP 503');
    return JSON.parse(await fixture('cargo-serde.json'));
  };
  await assert.rejects(session.lookup(key, get), /HTTP 503/);
  fail = false;
  const [first, second] = await Promise.all([session.lookup(key, get), session.lookup(key, get)]);
  assert.equal(first, second);
  assert.equal(requests, 2);
  const file = join(directory, 'cargo', 'serde', '1.0.200.json');
  assert.equal(JSON.parse(await readFile(file, 'utf8')).license, 'MIT OR Apache-2.0');
  await writeFile(file, 'not json');
  const fresh = new RegistrySession(() => directory);
  const again = await fresh.lookup(key, get);
  assert.ok('record' in again && 'record' in first);
  assert.deepEqual({ ...again.record, fetchedAt: '' }, { ...first.record, fetchedAt: '' });
  assert.equal(requests, 3);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).license, 'MIT OR Apache-2.0');
});

test('only rows the lockfile proves public are queried; the rest are skipped and counted', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-registry-scan-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const yarn = `# yarn lockfile v1

public@^1.0.0:
  version "1.0.0"
  resolved "https://registry.yarnpkg.com/public/-/public-1.0.0.tgz#0000000000000000000000000000000000000000"

private@^1.0.0:
  version "1.0.0"
  resolved "https://npm.private.example/private/-/private-1.0.0.tgz"

missing@^2.0.0:
  version "2.0.0"
  resolved "https://registry.npmjs.org/missing/-/missing-2.0.0.tgz"
`;
  const cargo = `version = 3

[[package]]
name = "serde"
version = "1.0.200"
source = "registry+https://github.com/rust-lang/crates.io-index"

[[package]]
name = "internal"
version = "0.1.0"
source = "sparse+https://cargo.private.example/index/"
`;
  // A license the lockfile declares wins, so only the bare package is asked about.
  const npmLock = JSON.stringify({ lockfileVersion: 3, packages: { '': { name: 'app' },
    'node_modules/licensed': { version: '1.0.0', license: 'ISC', resolved: 'https://registry.npmjs.org/licensed/-/licensed-1.0.0.tgz' },
    'node_modules/bare': { version: '3.0.0', resolved: 'https://registry.npmjs.org/bare/-/bare-3.0.0.tgz' } } });
  const asked: string[] = [];
  respond(t, url => {
    asked.push(url.href);
    if (url.href === 'https://registry.npmjs.org/bare/3.0.0') return Response.json({ license: 'BSD-3-Clause' });
    if (url.href === 'https://registry.npmjs.org/public/1.0.0') return Response.json({ license: 'MIT' });
    if (url.href === 'https://crates.io/api/v1/crates/serde/1.0.200') return Response.json({ version: { license: 'MIT OR Apache-2.0' } });
    return new Response('Not Found', { status: 404 });
  });
  const files = [{ path: 'web/yarn.lock', bytes: Buffer.from(yarn) }, { path: 'Cargo.lock', bytes: Buffer.from(cargo) },
    { path: 'package-lock.json', bytes: Buffer.from(npmLock) }];
  const session = new RegistrySession(() => directory);
  const scan = await scanRegistries(files, { session });
  assert.deepEqual(asked.sort(), ['https://crates.io/api/v1/crates/serde/1.0.200', 'https://registry.npmjs.org/bare/3.0.0',
    'https://registry.npmjs.org/missing/2.0.0', 'https://registry.npmjs.org/public/1.0.0']);
  assert.deepEqual(scan.summary, { resolved: 3, notFound: 1, unresolved: 0, skipped: 2 });
  assert.deepEqual(scan.licenses.map(({ path, license }) => [path, license]).sort(),
    [['Cargo.lock', 'MIT OR Apache-2.0'], ['package-lock.json', 'BSD-3-Clause'], ['web/yarn.lock', 'MIT']]);
  assert.deepEqual(scan.records.map(({ ecosystem, name }) => [ecosystem, name]), [['cargo', 'serde'], ['npm', 'bare'], ['npm', 'public']]);
  const scoped = await scanRegistries(files, { session, include: path => path === 'Cargo.lock' });
  assert.deepEqual(scoped.summary, { resolved: 1, notFound: 0, unresolved: 0, skipped: 1 });
  assert.equal(asked.length, 4, 'the session answers again without a request');
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', (ms: number) => ms === 60_000 ? AbortSignal.abort(new DOMException('Budget', 'TimeoutError')) : timeout(ms));
  const late = await scanRegistries(files, { session: new RegistrySession(() => directory) });
  assert.deepEqual(late.summary, { resolved: 3, notFound: 1, unresolved: 0, skipped: 2 }, 'cached answers count after the budget');
  const cold = await scanRegistries(files, { session: new RegistrySession(() => join(directory, 'cold')) });
  assert.deepEqual(cold.summary, { resolved: 0, notFound: 0, unresolved: 4, skipped: 2, reason: 'The 60 s registry time budget ran out' });
  assert.equal(asked.length, 4);
});
