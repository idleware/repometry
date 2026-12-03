import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { LocalReportStore } from '@repometry/report/internal/json/store/local-store.js';

const exec = promisify(execFile);

test('the CLI uses configured HTTP mirrors, scopes requests and saves their options', async t => {
  const root = await mkdtemp(join(tmpdir(), 'repometry-network-mirrors-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, 'repo');
  const output = join(root, 'store');
  await mkdir(repo);
  const requests: { path: string | undefined; agent: string | undefined; data: string }[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const data = Buffer.concat(chunks).toString('utf8');
    requests.push({ path: request.url, agent: request.headers['user-agent'], data });
    if (request.url === '/osv/v1/querybatch') response.end(JSON.stringify({ results: [{}] }));
    else if (request.url?.startsWith('/npm/')) response.end(JSON.stringify({ license: 'MIT' }));
    else if (request.url?.startsWith('/nuget/')) response.end(JSON.stringify({ catalogEntry: { licenseExpression: 'MIT' } }));
    else response.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  await writeFile(join(repo, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: {
    '': { name: 'fixture' },
    'node_modules/public-item': { version: '1.0.0', resolved: 'https://registry.npmjs.org/public-item/-/item.tgz' },
    'node_modules/mirror-item': { version: '2.0.0', resolved: base + '/dist/item.tgz' },
    'node_modules/other-item': { version: '3.0.0', resolved: 'https://unconfigured.example/item.tgz' },
  } }));
  await writeFile(join(repo, 'packages.lock.json'), JSON.stringify({ version: 1, dependencies: {
    net8: { 'Newtonsoft.Json': { type: 'Direct', resolved: '13.0.3' } },
  } }));
  await writeFile(join(repo, 'NuGet.Config'), '<configuration><packageSources><clear/>'
    + `<add key="mirror" value="${base}/feed/v3/index.json"/>`
    + '</packageSources></configuration>');
  const config = { plugins: [
    { use: '@repometry/advisories', options: { baseUrl: base + '/osv' } },
    { use: '@repometry/registry', options: { mirrors: { npm: base + '/npm', nuget: base + '/nuget' } } },
  ] };
  const entry = resolve('../repometry/target/main/ts/cli/main.js');
  const env = { ...process.env, REPOMETRY_CACHE_DIR: join(root, 'cache') };
  const run = (...args: string[]) => exec(process.execPath, [entry, ...args], { cwd: repo, env });
  const version = (await run('--version')).stdout.trim().split(/\s+/)[0];
  const result = await run('analyze', '--working-tree', '--config', JSON.stringify(config), '--store', output);
  const saved = await new LocalReportStore(output).read(JSON.parse(result.stdout).subject);
  const settings = saved.appliedConfig.plugins as readonly { id: string; settings?: unknown }[];
  assert.deepEqual(settings.find(({ id }) => id === 'registry')?.settings, config.plugins[1]!.options);
  assert.deepEqual(settings.find(({ id }) => id === 'advisories')?.settings, config.plugins[0]!.options);
  assert.deepEqual(requests.map(({ path }) => path).sort(), [
    '/npm/mirror-item/2.0.0', '/npm/public-item/1.0.0', '/nuget/v3/registration5-semver1/newtonsoft.json/13.0.3.json', '/osv/v1/querybatch',
  ]);
  assert.deepEqual([...new Set(requests.map(({ agent }) => agent))], ['repometry/' + version]);
  assert.deepEqual(JSON.parse(requests.find(({ path }) => path === '/osv/v1/querybatch')!.data),
    { queries: [{ package: { purl: 'pkg:npm/public-item@1.0.0' } }] });
});
