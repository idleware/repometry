import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, get, request } from 'node:http';
import { connect } from 'node:net';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { siteSummary } from '@repometry/report/internal/html/site/export-site.js';
import { validateSummary } from '@repometry/report/internal/json/validation/summary-validation.js';
import { repositoryName, resolveSourceLocator } from '../../main/ts/compose/sources.js';
import { clearCaches } from '../../main/ts/api/cache/root.js';
import { cachedBlob } from '../../main/ts/api/git/source-cache.js';
import { sourceResponse } from '@repometry/report/internal/html/site/source-route.js';
import { serveAssets } from '@repometry/report/internal/html/site/server.js';


test('source locators are a valid part of every summary', () => {
  const sources = { provider: 'local', url: './sources/{revision}/{path}' };
  for (const mode of ['local', 'private'] as const) {
    const options = { mode, sources };
    const summary: unknown = JSON.parse(siteSummary([], options).toString('utf8'));
    assert.ok(validateSummary(summary));
    assert.deepEqual((summary as { sources?: unknown }).sources, sources);
  }
});

test('auto selects CI before remotes and explicit providers resolve subgroup and enterprise URLs', () => {
  const github = resolveSourceLocator('auto', { env: {}, remotes: ['git@github.com:semrel-extra/zx-semrel.git'] });
  assert.deepEqual(github, {
    provider: 'github', url: 'https://raw.githubusercontent.com/semrel-extra/zx-semrel/{revision}/{path}',
    web: 'https://github.com/semrel-extra/zx-semrel/blob/{revision}/{path}#L{line}',
  });
  const gitlab = resolveSourceLocator('auto', {
    env: { CI_PROJECT_PATH: 'group/sub/project', CI_SERVER_URL: 'https://gitlab.example' },
    remotes: ['https://github.com/semrel-extra/zx-semrel.git'],
  });
  assert.equal(gitlab?.url, 'https://gitlab.example/api/v4/projects/group%2Fsub%2Fproject/repository/files/{path:component}/raw?ref={revision}');
  const enterprise = resolveSourceLocator('github', {
    env: { GITHUB_REPOSITORY: 'owner/repo', GITHUB_SERVER_URL: 'https://github.example' }, remotes: [],
  });
  assert.equal(enterprise?.url, 'https://github.example/owner/repo/raw/{revision}/{path}');
  assert.equal(resolveSourceLocator('none', { env: {}, remotes: ['git@github.com:owner/repo.git'] }), undefined);
  assert.equal(resolveSourceLocator('auto', { env: {}, remotes: ['/tmp/local-repo'] })?.provider, 'local');
});

test('an explicit GitLab provider uses the self-managed remote without guessing its forge', () => {
  const remotes = ['https://git.example:8443/group/subgroup/project.git'];
  assert.equal(resolveSourceLocator('auto', { env: {}, remotes })?.provider, 'local');
  assert.equal(resolveSourceLocator('gitlab', { env: {}, remotes })?.web,
    'https://git.example:8443/group/subgroup/project/-/blob/{revision}/{path}#L{line}');
  assert.equal(resolveSourceLocator('gitlab', { env: {}, remotes: ['git@git.example:group/project.git'] })?.web,
    'https://git.example/group/project/-/blob/{revision}/{path}#L{line}');
  assert.equal(resolveSourceLocator('gitlab', {
    env: { CI_PROJECT_PATH: 'group/sub/project', CI_SERVER_URL: 'https://git.example/gitlab' }, remotes: [],
  })?.web, 'https://git.example/gitlab/group/sub/project/-/blob/{revision}/{path}#L{line}');
});

test('a forge source names its repository in full; local files and no source name none', () => {
  const named = (option: string, remotes: string[], env = {}) => repositoryName(resolveSourceLocator(option, { env, remotes }));
  assert.equal(named('auto', ['git@github.com:qiwi/pijma.git']), 'qiwi/pijma');
  assert.equal(named('github', [], { GITHUB_REPOSITORY: 'owner/blob', GITHUB_SERVER_URL: 'https://github.example' }), 'owner/blob');
  assert.equal(named('auto', ['https://gitlab.com/group/sub/project.git']), 'group/sub/project');
  // A GitLab server under its own path adds nothing to the group path.
  assert.equal(named('gitlab', [], { CI_PROJECT_PATH: 'group/sub/project', CI_SERVER_URL: 'https://git.example/gitlab' }), 'group/sub/project');
  assert.equal(named('auto', ['/tmp/pijma']), undefined);
  assert.equal(named('none', ['git@github.com:qiwi/pijma.git']), undefined);
  assert.equal(repositoryName({ provider: 'custom', url: 'https://example.com/{path}' }), undefined);
});

test('source requests read only listed paths at a full report revision', async () => {
  const sha = 'a'.repeat(40);
  const path = 'src/with spaces.ts';
  const bytes = Buffer.from('export const n = 3;');
  let reads = 0;
  const access = { async read() { reads++; return bytes; } };
  const listed = async (revision: string, requested: string) => revision === sha && requested === path;
  assert.deepEqual(await sourceResponse(`sources/${sha}/src/with%20spaces.ts`, access, listed), bytes);
  assert.equal(await sourceResponse(`sources/${sha}/README.md`, access, listed), undefined);
  assert.equal(await sourceResponse('sources/a/src/with%20spaces.ts', access, listed), undefined);
  assert.equal(await sourceResponse(`sources/${sha}/src/bad%0Aname.ts`, access, async () => true), undefined);
  assert.equal(reads, 1);
});

test('the viewer accepts loopback host aliases and rejects unrelated hosts', async t => {
  const site = await serveAssets(0, async () => Buffer.from('report'));
  t.after(site.close);
  const { port } = new URL(site.url);
  async function status(host: string) {
    return new Promise<number | undefined>((resolve, reject) => {
      get(site.url, { headers: { host } }, response => {
        response.resume();
        resolve(response.statusCode);
      }).on('error', reject);
    });
  }
  assert.equal(await status(`127.0.0.1:${port}`), 200);
  assert.equal(await status(`localhost:${port}`), 200);
  assert.equal(await status(`[::1]:${port}`), 200);
  assert.equal(await status(`other.example:${port}`), 403);
  assert.equal(await status(`localhost:${Number(port) + 1}`), 403);
});

test('the blob cache reuses a Git object until the cache is cleared', async t => {
  const root = await mkdtemp(join(tmpdir(), 'repometry-source-cache-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bytes = Buffer.from('export const n = 3;');
  const oid = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  let loads = 0;
  const load = async () => { loads++; return bytes; };
  assert.deepEqual(await cachedBlob(root, oid, load), bytes);
  assert.deepEqual(await cachedBlob(root, oid, load), bytes);
  assert.deepEqual(await readFile(join(root, 'sources', oid.slice(0, 2), oid)), bytes);
  assert.equal(loads, 1);
  await clearCaches(root);
  assert.deepEqual(await cachedBlob(root, oid, load), bytes);
  assert.equal(loads, 2);
});

test('cache clear removes parser data, source blobs, clones, registry metadata and HTML projections', async t => {
  const cache = await mkdtemp(join(tmpdir(), 'repometry-clear-cache-'));
  t.after(() => rm(cache, { recursive: true, force: true }));
  const names = ['sources', 'go-parsers-v1', 'repos', 'registry', 'html-projections'];
  await Promise.all(names.map(name => mkdir(join(cache, name))));
  const result = execFileSync(process.execPath, [resolve('target/main/ts/cli/main.js'), 'cache', 'clear'],
    { env: { ...process.env, REPOMETRY_CACHE_DIR: cache }, encoding: 'utf8' });
  assert.deepEqual(JSON.parse(result).cleared, names);
  await Promise.all(names.map(name => assert.rejects(access(join(cache, name)), { code: 'ENOENT' })));
});

type Reply = { status: number | undefined; headers: Record<string, string | string[] | undefined>; body: string };

/** A raw request: the path goes out as written, with the method and headers given, and the host a loopback one. */
function exchange(site: { url: string }, path: string, method = 'GET', headers: Record<string, string> = {}): Promise<Reply> {
  const { hostname, port } = new URL(site.url);
  return new Promise((resolve, reject) => {
    request({ hostname, port, path, method, headers }, response => {
      const chunks: Buffer[] = [];
      response.on('data', chunk => chunks.push(chunk as Buffer));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks).toString() }));
    }).on('error', reject).end();
  });
}

test('the viewer answers only GET and HEAD and names the allowed methods otherwise', async t => {
  const site = await serveAssets(0, async () => Buffer.from('report'));
  t.after(site.close);
  for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
    const reply = await exchange(site, '/', method);
    assert.equal(reply.status, 405, method);
    assert.equal(reply.headers.allow, 'GET, HEAD', method);
    assert.equal(reply.body, '', method);
  }
});

test('a failing asset read answers 500 with no body and an unknown asset 404', async t => {
  const site = await serveAssets(0, async name => {
    if (name === 'broken.json') throw new Error('secret failure detail');
    return name === 'present.json' ? Buffer.from('{}') : undefined;
  });
  t.after(site.close);
  const broken = await exchange(site, '/broken.json');
  assert.deepEqual([broken.status, broken.body], [500, '']);
  const missing = await exchange(site, '/missing.json');
  assert.deepEqual([missing.status, missing.body], [404, '']);
  assert.equal((await exchange(site, '/present.json')).status, 200);
});

test('assets carry a type by extension, sources are plain text, and every reply is uncached and not sniffed', async t => {
  const seen: string[] = [];
  const site = await serveAssets(0, async name => { seen.push(name); return Buffer.from('<b>x</b>'); });
  t.after(site.close);
  const types: Record<string, string> = {
    '/': 'text/html; charset=utf-8', '/a.css': 'text/css; charset=utf-8', '/a.js': 'text/javascript; charset=utf-8',
    '/a.json': 'application/json; charset=utf-8', '/a.svg': 'image/svg+xml', '/a.tsv': 'text/tab-separated-values; charset=utf-8',
    '/a.gz': 'application/octet-stream', '/sources/a/page.html': 'text/plain; charset=utf-8',
  };
  for (const [path, type] of Object.entries(types)) {
    const { status, headers, body } = await exchange(site, path);
    assert.deepEqual([path, status, headers['content-type']], [path, 200, type]);
    assert.deepEqual([headers['cache-control'], headers['x-content-type-options'], headers['content-length'], body],
      ['no-store', 'nosniff', '8', '<b>x</b>']);
  }
  assert.equal(seen[0], 'index.html');
});

test('HEAD returns the headers of a GET with no body, and a query string does not reach the asset lookup', async t => {
  const seen: string[] = [];
  const site = await serveAssets(0, async name => { seen.push(name); return Buffer.from('report'); });
  t.after(site.close);
  const head = await exchange(site, '/data.json?v=1&x=/../y', 'HEAD');
  assert.deepEqual([head.status, head.headers['content-length'], head.body], [200, '6', '']);
  assert.deepEqual(seen, ['data.json']);
});

test('an HTTP/1.0 request without a Host header is refused', async t => {
  const site = await serveAssets(0, async () => Buffer.from('report'));
  t.after(site.close);
  const { port } = new URL(site.url);
  const reply = await new Promise<string>((resolve, reject) => {
    const socket = connect(Number(port), '127.0.0.1', () => socket.write('GET / HTTP/1.0\r\n\r\n'));
    let text = '';
    socket.on('data', chunk => { text += chunk.toString(); }).on('end', () => resolve(text)).on('error', reject);
  });
  assert.match(reply, /^HTTP\/1\.1 403 /);
  assert.ok(!reply.includes('report'));
});

test('the viewer still starts when another process holds the IPv6 loopback port', async t => {
  const blocker: Server = createServer();
  const held = await new Promise<boolean>(resolve => {
    blocker.once('error', () => resolve(false));
    blocker.listen(0, '::1', () => resolve(true));
  });
  t.after(() => { blocker.close(); });
  if (!held) return t.skip('IPv6 loopback is unavailable');
  const { port } = blocker.address() as { port: number };
  const site = await serveAssets(port, async () => Buffer.from('report'));
  t.after(site.close);
  assert.equal(site.url, `http://127.0.0.1:${port}/`);
  assert.equal((await exchange(site, '/')).body, 'report');
});

test('a source request cannot leave the repository path space, even for a path the report lists', async () => {
  const sha = 'a'.repeat(40);
  const reads: string[] = [];
  const access = { async read(_revision: string, path: string) { reads.push(path); return Buffer.from('x'); } };
  const everything = async () => true;
  for (const tail of ['../secret', '%2e%2e/secret', 'src/../../secret', './a', 'src//a', 'src%2F..%2Fa', '%2Fetc%2Fpasswd', 'C:/a', 'a%5Cb', 'a%00b', '%E0%A4%A']) {
    assert.equal(await sourceResponse(`sources/${sha}/${tail}`, access, everything), undefined, tail);
  }
  assert.equal(await sourceResponse(`sources/${sha}/a`, undefined, everything), undefined);
  assert.deepEqual(reads, []);
});
