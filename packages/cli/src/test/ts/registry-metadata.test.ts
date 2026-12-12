import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { dependencyInventory } from '@repometry/core/internal/model/dependency-inventory.js';
import { dependencyRegistry, reportRegistryRecords } from '@repometry/core/internal/model/dependency-registry.js';
import type { Report } from '@repometry/core/internal/model/report.js';
import { gitText } from '../../main/ts/api/git/git.js';
import { inspectWithOptions } from '../../main/ts/compose/inspect.js';
import { loadPlugins } from '../../main/ts/compose/load-plugins.js';
import { exportSite } from '@repometry/report/internal/html/site/export-site.js';
import { LocalReportStore } from '@repometry/report/internal/json/store/local-store.js';
import { exportedInventories } from './helpers/dependency-files.js';

function reportRegistry(products: NonNullable<Report['pluginData']>['products'] | undefined) {
  const value = products?.[dependencyRegistry.id]?.[0]?.value;
  return dependencyRegistry.accepts(value) ? value : undefined;
}

const entry = (name: string, version: string, registry = 'https://registry.yarnpkg.com') =>
  `${name}@^${version}:\n  version "${version}"\n  resolved "${registry}/${name}/-/${name}-${version}.tgz#${'0'.repeat(40)}"\n`;
const lockfile = (...entries: string[]) => '# yarn lockfile v1\n\n' + entries.join('\n');

/** A repository with two commits of a Yarn lockfile, a cache folder for this test, and a recorded registry. */
async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'repometry-registry-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const previous = process.env.REPOMETRY_CACHE_DIR;
  process.env.REPOMETRY_CACHE_DIR = join(root, 'cache');
  t.after(() => {
    if (previous === undefined) delete process.env.REPOMETRY_CACHE_DIR;
    else process.env.REPOMETRY_CACHE_DIR = previous;
  });
  const directory = join(root, 'repo');
  await mkdir(directory);
  const git = (...args: string[]) => gitText(directory, ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  await git('init', '--quiet');
  const commit = async (text: string) => {
    await writeFile(join(directory, 'yarn.lock'), text);
    await git('add', 'yarn.lock');
    await git('commit', '--quiet', '-m', 'lock');
    return (await git('rev-parse', 'HEAD')).trim();
  };
  const first = await commit(lockfile(entry('left-pad', '1.3.0'), entry('missing', '2.0.0'),
    entry('internal', '1.0.0', 'https://npm.private.example')));
  const second = await commit(lockfile(entry('left-pad', '1.3.0'), entry('missing', '2.0.0'),
    entry('internal', '1.0.0', 'https://npm.private.example'), entry('rake-js', '4.0.0')));
  const requests: string[] = [];
  const documents: Readonly<Record<string, unknown>> = {
    'https://registry.npmjs.org/left-pad/1.3.0': { license: 'MIT', author: { name: 'azer' } },
    'https://registry.npmjs.org/rake-js/4.0.0': { license: 'Apache-2.0', maintainers: [{ name: 'someone', email: 'someone@example.invalid' }] },
  };
  const fetch = t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    init.signal?.throwIfAborted();
    requests.push(url.href);
    assert.match(new Headers(init.headers).get('user-agent') ?? '', /^repometry\/\d+\.\d+\.\d+/);
    const document = documents[url.href];
    return document === undefined ? new Response('Not Found', { status: 404 }) : Response.json(document);
  });
  return { root, directory, first, second, requests, fetch };
}

const registry = (directory: string) => loadPlugins([{ use: '@repometry/registry' }], directory, undefined);
const unverified = (report: Report) => report.findings?.filter(row => row.rule === 'unverified-dependencies').map(row => row.message);

test('registry metadata is opt-in, licenses the inventory, and is shared across commits, runs and repositories', async t => {
  const { root, directory, first, second, requests } = await fixture(t);
  const output = join(root, 'store');
  const at = (revision: string) => ({ directory, output, source: { revision } }) as const;

  const without = await inspectWithOptions(at(first), { recordChurn: false });
  assert.equal(requests.length, 0);
  assert.equal(reportRegistry(without.pluginData?.products), undefined);
  assert.deepEqual(unverified(without), ['No license data for 3 npm dependencies in this lockfile. Import an SBOM to check the licenses.']);

  const plugins = await registry(directory);
  const checked = await inspectWithOptions({ ...at(first), plugins }, { recordChurn: false });
  assert.equal(checked.status, 'complete', JSON.stringify(checked.diagnostics));
  // The private package's name never leaves the machine; the unknown version is asked about once.
  assert.deepEqual(requests.sort(), ['https://registry.npmjs.org/left-pad/1.3.0', 'https://registry.npmjs.org/missing/2.0.0']);
  assert.deepEqual(reportRegistry(checked.pluginData?.products), { resolved: 1, notFound: 1, unresolved: 0, skipped: 1 });
  assert.deepEqual(unverified(checked), ['No license data for 2 npm dependencies in this lockfile. Import an SBOM to check the licenses.']);
  const leftPad = dependencyInventory(checked.pluginData?.products)?.[0]?.packages.find(row => row.name === 'left-pad');
  assert.equal(leftPad?.license, 'MIT');
  assert.equal(leftPad?.licenseSource, 'registry');
  const [record] = reportRegistryRecords(checked.pluginData?.products) ?? [];
  assert.deepEqual({ ...record, fetchedAt: undefined }, { ecosystem: 'npm', name: 'left-pad', version: '1.3.0', license: 'MIT',
    authors: ['azer'], fetchedAt: undefined });
  const stored = JSON.parse(await readFile(join(output, 'registry', 'npm', 'left-pad', '1.3.0.json'), 'utf8'));
  assert.deepEqual(stored, record);
  const cached = JSON.parse(await readFile(join(root, 'cache', 'registry', 'npm', 'missing', '2.0.0.json'), 'utf8'));
  assert.equal(cached.notFound, true);

  const later = await inspectWithOptions({ ...at(second), plugins }, { recordChurn: false });
  assert.deepEqual(requests.slice(2), ['https://registry.npmjs.org/rake-js/4.0.0'], 'the next commit asks only about the new version');
  assert.deepEqual(reportRegistry(later.pluginData?.products), { resolved: 2, notFound: 1, unresolved: 0, skipped: 1 });
  assert.deepEqual(reportRegistryRecords(later.pluginData?.products)?.map(({ name, authors }) => [name, authors]),
    [['left-pad', ['azer']], ['rake-js', ['someone']]]);

  // Another run with an empty report store, as for another repository using the same versions, reads the machine cache.
  const elsewhere = await inspectWithOptions({ ...at(second), output: join(root, 'other-store'), plugins: await registry(directory) },
    { recordChurn: false });
  assert.equal(requests.length, 3);
  assert.deepEqual(reportRegistry(elsewhere.pluginData?.products), reportRegistry(later.pluginData?.products));

  const store = new LocalReportStore(output);
  await store.save(later);
  const html = join(root, 'html');
  await exportSite(store, html);
  const packages = (await exportedInventories(html))
    .flatMap(asset => asset.inputs.flatMap(input => input.packages));
  assert.ok(packages.some(row => row.name === 'rake-js' && row.license === 'Apache-2.0' && row.licenseSource === 'registry'));
  assert.ok(packages.some(row => row.name === 'internal' && row.license === undefined && row.licenseSource === undefined));
});

test('a registry the budget or the request timeout does not reach leaves the analysis partial with the reason', async t => {
  const { root, directory, first, requests } = await fixture(t);
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  let expired = 60_000;
  t.mock.method(AbortSignal, 'timeout', (ms: number) => ms === expired ? AbortSignal.abort(new DOMException('Expired', 'TimeoutError')) : timeout(ms));
  const run = async () => inspectWithOptions({ directory, output: join(root, 'store'), source: { revision: first },
    plugins: await registry(directory) }, { recordChurn: false });

  const budget = await run();
  assert.equal(requests.length, 0);
  assert.equal(budget.status, 'partial');
  assert.ok(budget.diagnostics.some(row => row.message === 'Registry metadata not resolved for 2 dependencies: The 60 s registry time budget ran out'),
    JSON.stringify(budget.diagnostics));
  assert.deepEqual(reportRegistry(budget.pluginData?.products), { resolved: 0, notFound: 0, unresolved: 2, skipped: 1,
    reason: 'The 60 s registry time budget ran out' });
  assert.deepEqual(unverified(budget), ['No license data for 3 npm dependencies in this lockfile. Import an SBOM to check the licenses.']);

  expired = 10_000;
  const slow = await run();
  assert.equal(slow.status, 'partial');
  assert.deepEqual(reportRegistry(slow.pluginData?.products)?.reason, 'registry.npmjs.org did not answer within 10 s');

  expired = -1;
  const recovered = await run();
  assert.equal(recovered.status, 'complete');
  assert.deepEqual(reportRegistry(recovered.pluginData?.products), { resolved: 1, notFound: 1, unresolved: 0, skipped: 1 });
});
