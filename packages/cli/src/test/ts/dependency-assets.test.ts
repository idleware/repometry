import { siteFiles } from './helpers/site-files.js';
import { decodeViewerSummary } from '@repometry/report/internal/json/wire/viewer-summary.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { licenseDependencyInventory } from '@repometry/core/internal/model/license-evidence.js';
import type { TestContext } from 'node:test';
import { gitReportObjects, GitReportReader } from '../../main/ts/api/git/git-reader.js';
import { inspect } from '../../main/ts/compose/inspect.js';
import { writeLocalAdvisory } from '@repometry/report/internal/json/store/advisory-files.js';
import { LocalObjectStore } from '@repometry/report/internal/json/store/object-store.js';
import { objectName } from '@repometry/report/internal/json/store/report-objects.js';
import { exportSite } from '@repometry/report/internal/html/site/export-site.js';
import { serveSite } from '@repometry/report/internal/html/site/local-server.js';
import { tryGitExport } from '../../main/ts/cli/git-export.js';
import { serveExportedSite } from '@repometry/report/internal/html/site/exported-server.js';
import { dependencyDetails } from '@repometry/report/internal/json/projections/dependencies.js';
import { commitSummary } from '@repometry/report/internal/json/projections/commit-summary.js';
import { LocalReportStore } from '@repometry/report/internal/json/store/local-store.js';
import { legacyStoredReportSchema } from '@repometry/report/internal/json/store/report-tree.js';
import { validateSummaryIndex } from '@repometry/report/internal/json/validation/summary-validation.js';
import { inspectionDecoder } from '@repometry/report/internal/json/wire/inspection-delta.js';
import { decodeDependencyAsset, dependencyParts } from '@repometry/report/internal/json/wire/dependency-table.js';

async function fixture(t: TestContext, withComposer = true, withNpmMarks = true) {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-dependencies-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const output = join(directory, '.repometry', 'data');
  await writeFile(join(directory, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: {
    '': { devDependencies: { approved: '^1' } },
    'node_modules/approved': {
      name: 'approved', version: '1.0.0', license: 'MIT', dev: true, optional: true, dependencies: { denied: '^2' },
      resolved: 'https://registry.npmjs.org/approved/-/approved-1.0.0.tgz', integrity: 'sha512-fixture-digest',
      ...(withNpmMarks ? { hasInstallScript: true, deprecated: 'Move to a maintained version' } : {}),
    },
    'node_modules/denied': {
      version: '2.0.0', license: 'BUSL-1.1', optional: true,
      resolved: 'git+https://fixture-user:fixture-secret@example.invalid/denied.git#123456',
    },
    'node_modules/legacy': { version: '3.0.0', license: 'ISC' },
  } }, null, 2));
  if (withComposer) {
    await writeFile(join(directory, 'composer.json'), JSON.stringify({ name: 'demo/project', require: { 'demo/library': '^1' } }));
    await writeFile(join(directory, 'composer.lock'), JSON.stringify({ packages: [
      { name: 'demo/library', version: '1.2.3', license: ['MIT'], source: { type: 'git', url: 'https://example.invalid/repo' },
        dist: { type: 'zip', url: 'https://example.invalid/archive.zip', shasum: '', reference: 'a'.repeat(40) },
        'notification-url': 'https://packagist.org/downloads/' },
    ] }, null, 2));
  }
  const captured = await inspect({ directory, output, source: { workingTree: true } });
  const report = { ...captured, subject: { kind: 'commit', id: 'd'.repeat(40) } as const };
  const legacy = { ...report, subject: { kind: 'commit', id: 'e'.repeat(40) } as const, pluginData: undefined };
  return { directory, report, legacy, store: new LocalReportStore(output) };
}

const counts = { total: 4, direct: 2, inputs: 2, withFindings: 1 };

test('an export references a compact dependency asset and reports only counts in its history', async t => {
  const { report, legacy, store, directory } = await fixture(t);
  const unchanged = { ...report, subject: { ...report.subject, id: 'f'.repeat(40) } };
  const files = await siteFiles([report, unchanged, legacy]);
  const summary: unknown = decodeViewerSummary(JSON.parse(files.get('summary.json')!.toString()));
  assert.ok(validateSummaryIndex(summary));
  const row = summary.commits.find(({ sha }) => sha === report.subject.id)!;
  const older = summary.commits.find(({ sha }) => sha === legacy.subject.id)!;
  assert.deepEqual(row.dependencies, counts);
  assert.equal(older.dependencies, undefined);
  assert.ok(!files.get('summary.json')!.includes('demo/library'));
  const decode = inspectionDecoder(async name => files.get(name)?.toString(), async name => files.get(name));
  const details = await decode(row.detail!);
  const olderDetails = await decode(older.detail!);
  assert.equal(olderDetails.inspection.dependencyAsset, undefined);
  const name = details.inspection.dependencyAsset!;
  const second = summary.commits.find(({ sha }) => sha === unchanged.subject.id)!;
  assert.equal((await decode(second.detail!)).inspection.dependencyAsset, name);
  // One index for both commits, and the parts it lists; every file is named by its content.
  const dependencyFiles = [...files.keys()].filter(key => key.startsWith('dependencies/'));
  const bytes = files.get(name)!;
  const index = bytes.toString();
  const text = dependencyFiles.map(key => files.get(key)!.toString()).join('');
  assert.deepEqual(dependencyFiles.sort(), [name, ...dependencyParts(index).map(part => `dependencies/${part}.tsv`)].sort());
  for (const key of dependencyFiles) assert.equal(key, `dependencies/${createHash('sha256').update(files.get(key)!).digest('hex')}.tsv`);
  const asset = decodeDependencyAsset(index, new Map(dependencyParts(index).map(part => [part, files.get(`dependencies/${part}.tsv`)!.toString()])));
  assert.equal(asset.schema, 'urn:repometry:schema:viewer-dependencies:2');
  assert.ok(!Object.hasOwn(asset, 'sha'));
  assert.deepEqual(details.inspection.licenseInputs?.map(({ path, ecosystem }) => [path, ecosystem]),
    asset.inputs.map(({ path, ecosystem }) => [path, ecosystem]));
  const npm = asset.inputs.find(input => input.path === 'package-lock.json')!;
  assert.equal(npm.ecosystem, 'npm');
  assert.equal(npm.lockfile?.format, 'npm-3');
  assert.deepEqual(npm.facts, ['direct', 'integrity', 'installScripts', 'deprecated', 'edges', 'license']);
  assert.deepEqual(npm.lockfile?.edges, [
    { from: npm.lockfile?.roots[0], to: npm.packages[0]?.id },
    { from: npm.packages[0]?.id, to: npm.packages[1]?.id },
  ]);
  const npmInput = details.inspection.licenseInputs?.find(input => input.path === npm.path);
  assert.deepEqual(npmInput?.groups, [{ name: 'dev', count: 1 }, { name: 'optional', count: 2 }, { name: 'prod', count: 1 }]);
  assert.equal(npmInput?.unlabelled, 0);
  assert.deepEqual(npm.packages[0], { name: 'approved', version: '1.0.0', license: 'MIT', licenseKind: 'osi',
    groups: ['dev', 'optional'], line: 9, endLine: 22, source: 'registry', hasIntegrity: true, installScripts: true, id: '1', direct: true,
    deprecated: 'Move to a maintained version' });
  assert.equal(npm.packages[1]?.source, 'git');
  assert.equal(npm.packages[1]?.direct, false);
  assert.deepEqual(npm.packages[2]?.groups, ['prod']);
  assert.equal(npm.packages[1]?.licenseKind, 'other');
  assert.equal(npm.packages[2]?.source, undefined);
  assert.equal(npm.packages[2]?.hasIntegrity, undefined);
  assert.equal(npm.packages[2]?.installScripts, undefined);
  const composer = asset.inputs.find(input => input.path === 'composer.lock')!;
  assert.equal(composer.ecosystem, 'Composer');
  assert.equal(composer.lockfile?.ecosystem, 'composer');
  assert.deepEqual(composer.facts, ['direct', 'edges', 'license']);
  assert.equal(composer.packages[0]?.hasIntegrity, undefined);
  assert.equal(composer.packages[0]?.source, 'registry');
  assert.equal(composer.packages[0]?.license, 'MIT');
  assert.ok(!text.includes('https://example.invalid'));
  assert.deepEqual(composer.packages[0]?.groups, ['packages']);
  assert.equal(composer.packages[0]?.direct, true);
  assert.ok(composer.lockfile?.roots.length);
  assert.ok(composer.lockfile?.edges.length);
  assert.ok(!text.includes('fixture-secret'));
  assert.ok(!text.includes('fixture-digest'));

  await store.save(report);
  await store.save(unchanged);
  const destination = join(directory, 'export');
  await exportSite(store, destination);
  await exportSite(store, destination);
  assert.deepEqual(await readFile(join(destination, name)), bytes);
});

test('Composer records checksum availability only when a package carries a checksum', async t => {
  const { report, directory } = await fixture(t);
  const old = structuredClone(report);
  const inventory = old.pluginData!.products[licenseDependencyInventory]![0]!.value as { path: string; facts?: string[] }[];
  const oldComposer = inventory.find(row => row.path === 'composer.lock')!;
  assert.ok(!oldComposer.facts?.includes('integrity'));
  oldComposer.facts = [...oldComposer.facts ?? [], 'integrity'];
  assert.ok(!dependencyDetails(old)?.inputs.find(input => input.path === 'composer.lock')?.facts.includes('integrity'));
  delete oldComposer.facts;
  assert.ok(!dependencyDetails(old)?.inputs.find(input => input.path === 'composer.lock')?.facts.includes('integrity'));

  await writeFile(join(directory, 'composer.lock'), JSON.stringify({ packages: [
    { name: 'demo/library', version: '1.2.3', license: ['MIT'], dist: { shasum: 'd'.repeat(40) } },
    { name: 'demo/other', version: '1.0.0', license: ['MIT'], dist: { shasum: '', reference: 'a'.repeat(40) } },
  ] }));
  const output = join(directory, '.repometry', 'data');
  const captured = await inspect({ directory, output, source: { workingTree: true } });
  const composer = dependencyDetails(captured)?.inputs.find(input => input.path === 'composer.lock');
  assert.ok(composer);
  assert.ok(composer.facts.includes('integrity'));
  assert.deepEqual(composer.packages.map(row => row.hasIntegrity), [true, undefined]);

  await rm(join(directory, 'composer.json'));
  const withoutManifest = await inspect({ directory, output, source: { workingTree: true } });
  const stored = await new LocalReportStore(output).read(withoutManifest.subject);
  const legacy = dependencyDetails(stored)?.inputs.find(input => input.path === 'composer.lock');
  assert.deepEqual(legacy?.facts, ['integrity', 'license']);
  assert.equal(legacy?.packages[0]?.hasIntegrity, true);
});

test('view serves the same asset and recovers counts from an older stored summary header', async t => {
  const { report, store, directory } = await fixture(t);
  const unchanged = { ...report, subject: { ...report.subject, id: 'f'.repeat(40) } };
  await store.save(report);
  await store.save(unchanged);
  const path = join(directory, '.repometry', 'data', 'commits', report.subject.id, 'report.json');
  const raw = await readFile(path, 'utf8');
  const end = raw.indexOf('\n');
  const head = JSON.parse(raw.slice(0, end - 1) + '}');
  delete head.summary.dependencies;
  await writeFile(path, JSON.stringify(head).slice(0, -1) + ',\n' + raw.slice(end + 1));
  assert.deepEqual((await store.listSummaries())[0]?.dependencies, counts);
  assert.deepEqual((await store.listSummaries())[0]?.dependencies, counts);
  const server = await serveSite(store, 0);
  t.after(server.close);
  const address = (name: string) => new URL(name, server.url);
  const summary: unknown = await (await fetch(address('summary.json'))).json();
  assert.ok(validateSummaryIndex(summary));
  const row = summary.commits.find(row => row.sha === report.subject.id)!;
  const peer = summary.commits.find(row => row.sha === unchanged.subject.id)!;
  assert.deepEqual(row?.dependencies, counts);
  const decode = inspectionDecoder(async name => {
    const response = await fetch(address(name));
    return response.ok ? response.text() : undefined;
  });
  const detail = await decode(row.detail!);
  const name = detail.inspection.dependencyAsset!;
  const matching = await decode(peer.detail!);
  assert.equal(matching.inspection.dependencyAsset, name);
  const response = await fetch(address(name));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/tab-separated-values; charset=utf-8');
  const bytes = Buffer.from(await response.arrayBuffer());
  const site = await siteFiles([report, unchanged]);
  assert.deepEqual(bytes, site.get(name));
  // The parts the index lists are served beside it, as the export writes them.
  const parts = dependencyParts(bytes.toString()).map(part => `dependencies/${part}.tsv`);
  assert.ok(parts.length);
  for (const part of parts) assert.deepEqual(Buffer.from(await (await fetch(address(part))).arrayBuffer()), site.get(part));
  assert.equal((await fetch(address(name.replace(/[a-f0-9]{64}/, '0'.repeat(64))))).status, 404);
  assert.deepEqual(commitSummary(report).dependencies, counts);

  const destination = join(directory, 'export');
  await exportSite(store, destination);
  const exported = await serveExportedSite(destination, 0);
  t.after(exported.close);
  for (const file of [name, ...parts]) assert.deepEqual(Buffer.from(await (await fetch(new URL(file, exported.url))).arrayBuffer()), site.get(file));
});

test('shared repository products are stored once and older inline inventories still read', async t => {
  const { report, store, directory } = await fixture(t, false, false);
  const npm = dependencyDetails(report)?.inputs[0];
  assert.ok(npm);
  assert.ok(npm.facts.includes('installScripts') && npm.facts.includes('deprecated'));
  assert.ok(npm.packages.every(item => item.installScripts === undefined && item.deprecated === undefined));
  const second = { ...report, subject: { ...report.subject, id: 'f'.repeat(40) } };
  await store.save(report);
  await store.save(second);
  const reports = (await Promise.all([store.text(report.subject), store.text(second.subject)]))
    .map(text => JSON.parse(text));
  const product = `products/${licenseDependencyInventory}`;
  const object = reports[0].products[product] as string;
  assert.match(object, /^[a-f0-9]{32}-[a-f0-9]{8}$/);
  assert.equal(reports[1].products[product], object);
  assert.equal(reports[0].report.pluginData.products[licenseDependencyInventory], null);
  assert.equal(reports[1].report.pluginData.products[licenseDependencyInventory], null);
  assert.ok((await store.objects.ids()).includes(object));
  assert.deepEqual(JSON.parse((await store.objects.bytes(object))!.toString()), report.pluginData!.products[licenseDependencyInventory]);
  for (const captured of [report, second]) {
    assert.equal(JSON.stringify(await store.read(captured.subject)), JSON.stringify(captured));
    assert.deepEqual(commitSummary(captured).dependencies, { total: 3, direct: 1, inputs: 1, withFindings: 1 });
  }

  const inline = reports[0];
  delete inline.products[product];
  inline.report.pluginData.products[licenseDependencyInventory] = report.pluginData!.products[licenseDependencyInventory];
  inline.schema = legacyStoredReportSchema;
  inline.summary.revision = commitSummary(report).revision;
  inline.summary.dependencies.direct = 0;
  const { schema, summary, ...body } = inline;
  const output = join(directory, '.repometry', 'data');
  const path = join(output, 'commits', report.subject.id, 'report.json');
  await writeFile(path, `${JSON.stringify({ schema, summary }).slice(0, -1)},\n${JSON.stringify(body).slice(1)}\n`);
  assert.equal(JSON.stringify(await store.read(report.subject)), JSON.stringify(report));
  const summaries = await store.listSummaries();
  assert.equal(summaries.length, 2);
  for (const row of summaries) assert.deepEqual(row.dependencies, { total: 3, direct: 1, inputs: 1, withFindings: 1 });

  const indexPath = join(output, 'summary.json');
  const index = JSON.parse(await readFile(indexPath, 'utf8'));
  index.commits.find((row: { sha: string }) => row.sha === report.subject.id).dependencies.direct = 0;
  await writeFile(indexPath, JSON.stringify(index));
  const git = (...args: string[]) => execFileSync('git', ['-C', output, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q');
  git('add', '-A');
  const reader = new GitReportReader(output, git('write-tree'));
  assert.equal(JSON.stringify(await reader.read(second.subject)), JSON.stringify(second));
  for (const row of await reader.listSummaries()) assert.deepEqual(row.dependencies, { total: 3, direct: 1, inputs: 1, withFindings: 1 });
});

test('older npm inventories keep directness unrecorded when their snapshot has no graph', async t => {
  const { report } = await fixture(t, false);
  const data = structuredClone(report);
  const [source] = data.pluginData!.products[licenseDependencyInventory]![0]!.value as {
    facts?: unknown; lockfile?: unknown; packages: { id?: string; direct?: boolean }[];
  }[];
  delete source!.facts;
  delete source!.lockfile;
  for (const row of source!.packages) {
    delete row.id;
    delete row.direct;
  }
  const npm = dependencyDetails(data)?.inputs[0];
  assert.deepEqual(npm?.facts, ['integrity', 'installScripts', 'deprecated', 'license']);
  assert.deepEqual(commitSummary(data).dependencies, { total: 3, inputs: 1, withFindings: 1 });
});

test('a prepared Git tree serves its exported data with the installed viewer', async t => {
  const { directory, store } = await fixture(t);
  const destination = join(directory, 'export');
  await exportSite(store, destination);
  const summary = await readFile(join(destination, 'summary.json'));
  await writeFile(join(destination, 'index.html'), 'untrusted html');
  await writeFile(join(destination, 'viewer.js'), 'untrusted javascript');
  await writeFile(join(destination, 'private.json'), 'private');
  const git = (...args: string[]) => execFileSync('git', ['-C', destination, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q');
  git('add', '-A');
  const server = await tryGitExport(destination, git('write-tree'), 0, 'local title',
    () => { throw new Error('Public export requested local source access'); });
  assert.ok(server);
  t.after(() => server.close());
  const get = (path: string) => fetch(new URL(path, server.url));
  assert.deepEqual(Buffer.from(await (await get('summary.json')).arrayBuffer()), summary);
  assert.match(await (await get('/')).text(), /<html/);
  assert.doesNotMatch(await (await get('viewer.js')).text(), /untrusted javascript/);
  assert.equal((await get('private.json')).status, 404);
  assert.equal((await get('export-files.json')).status, 404);
});

test('a prepared Git tree serves the pull reviews its export lists, and a missing listed file fails the view', async t => {
  const { directory, store } = await fixture(t);
  const destination = join(directory, 'export-pulls');
  await exportSite(store, destination);
  const manifestPath = join(destination, 'export-files.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as { files: string[] };
  await writeFile(manifestPath, JSON.stringify({ ...manifest, files: [...manifest.files, 'pulls.json'] }));
  const git = (...args: string[]) => execFileSync('git', ['-C', destination, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q');
  git('add', '-A');
  const refused = await tryGitExport(destination, git('write-tree'), 0, undefined).then(opened => { opened?.close(); return 'served'; }, (error: unknown) => String(error));
  assert.match(refused, /Missing exported Git pull reviews/);
  await writeFile(join(destination, 'pulls.json'), '{"reviews":[]}');
  git('add', '-A');
  const server = await tryGitExport(destination, git('write-tree'), 0, undefined);
  assert.ok(server);
  t.after(() => server.close());
  assert.equal(await (await fetch(new URL('pulls.json', server.url))).text(), '{"reviews":[]}');
});

test('a Git report reader returns the stored advisory by ID, nothing for an unknown one, and refuses an invalid ID', async t => {
  const { directory, report, store } = await fixture(t);
  await store.save(report);
  const output = join(directory, '.repometry', 'data');
  const record = { id: 'CVE-2099-1', aliases: ['GHSA-xxxx-yyyy-zzzz'], modified: '2026-01-01T00:00:00.000Z', summary: 'Test advisory.', level: 'high' as const,
    cvss: { vector: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:N', score: 7.5 }, affected: [{ purl: 'pkg:npm/denied@2.0.0', fixed: ['2.0.1'] }],
    reference: 'https://osv.dev/vulnerability/CVE-2099-1' };
  await writeLocalAdvisory(output, record);
  const git = (...args: string[]) => execFileSync('git', ['-C', output, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q');
  git('add', '-A');
  const reader = new GitReportReader(output, git('write-tree'));
  assert.deepEqual(await reader.readAdvisory('CVE-2099-1'), record);
  assert.equal(await reader.readAdvisory('CVE-2099-2'), undefined);
  await assert.rejects(reader.readAdvisory('../escape'), /Invalid advisory ID/);
  await assert.rejects(new GitReportReader(output, 'refs/heads/none').readAdvisory('CVE-2099-1'), /is not a commit or tree/);
});

test('report objects of a Git tree are read by ID, and a tree that holds none of them or is unknown is an error', async t => {
  const { directory } = await fixture(t);
  const output = join(directory, 'objects-store');
  await mkdir(output);
  const text = '{"rows":[1,2]}';
  const id = objectName(text, 'src/a.js');
  await new LocalObjectStore(output).write(new Map([[id, text]]));
  const git = (...args: string[]) => execFileSync('git', ['-C', output, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q');
  git('add', '-A');
  const objects = await gitReportObjects(output, git('write-tree'));
  assert.deepEqual(await objects.read([id], true), [{ rows: [1, 2] }]);
  await assert.rejects(objects.read([objectName('{}', 'src/b.js')]), /is missing/);
  await assert.rejects(gitReportObjects(output, 'refs/heads/none'), /refs\/heads\/none is not a commit or tree in /);
});
