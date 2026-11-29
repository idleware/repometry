import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { inspect } from '../../main/ts/compose/inspect.js';
import { exportSite, siteFiles } from '../../main/ts/report/html/site/export-site.js';
import { serveSite } from '../../main/ts/report/html/site/local-server.js';
import { serveExportedSite } from '../../main/ts/report/html/site/exported-server.js';
import { commitSummary } from '../../main/ts/report/json/projections/commit-summary.js';
import { LocalReportStore } from '../../main/ts/report/json/store/local-store.js';
import { validateSummaryIndex } from '../../main/ts/report/json/validation/summary-validation.js';
import type { DependencyAsset, InspectionAsset } from '../../main/ts/report/json/wire/inspection-details-model.js';
import { unpackJson } from '../../main/ts/report/json/wire/compact-json.js';
import dependencySchema from '../../main/resources/report/json/viewer-dependencies-v1.schema.json' with { type: 'json' };

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-dependencies-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const output = join(directory, '.repometry', 'data');
  await writeFile(join(directory, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: {
    '': {},
    'node_modules/approved': {
      name: 'approved', version: '1.0.0', license: 'MIT', dev: true,
      resolved: 'https://registry.npmjs.org/approved/-/approved-1.0.0.tgz', integrity: 'sha512-fixture-digest',
      hasInstallScript: true, deprecated: 'Move to a maintained version',
    },
    'node_modules/denied': {
      version: '2.0.0', license: 'BUSL-1.1', optional: true,
      resolved: 'git+https://fixture-user:fixture-secret@example.invalid/denied.git#123456',
    },
    'node_modules/legacy': { version: '3.0.0', license: 'ISC', optional: true },
  } }, null, 2));
  await writeFile(join(directory, 'composer.json'), JSON.stringify({ name: 'demo/project', require: { 'demo/library': '^1' } }));
  await writeFile(join(directory, 'composer.lock'), JSON.stringify({ packages: [
    { name: 'demo/library', version: '1.2.3', license: ['MIT'], source: { type: 'git', url: 'https://example.invalid/repo' } },
  ] }, null, 2));
  const captured = await inspect({ directory, output, source: { workingTree: true } });
  const report = { ...captured, subject: { kind: 'commit', id: 'd'.repeat(40) } as const };
  const legacy = { ...report, subject: { kind: 'commit', id: 'e'.repeat(40) } as const, pluginData: undefined };
  return { directory, report, legacy, store: new LocalReportStore(output) };
}

const counts = { total: 4, direct: 1, inputs: 2, withFindings: 1 };
const decode = (text: string) => unpackJson(JSON.parse(text));

test('an export references a compact dependency asset and reports only counts in its history', async t => {
  const { report, legacy, store, directory } = await fixture(t);
  const files = await siteFiles([report, legacy]);
  const summary: unknown = JSON.parse(files.get('summary.json')!.toString());
  assert.ok(validateSummaryIndex(summary));
  const row = summary.commits.find(({ sha }) => sha === report.subject.id)!;
  const older = summary.commits.find(({ sha }) => sha === legacy.subject.id)!;
  assert.deepEqual(row.dependencies, counts);
  assert.equal(older.dependencies, undefined);
  assert.ok(!files.get('summary.json')!.includes('demo/library'));
  const details = decode(files.get(row.detail!)!.toString()) as InspectionAsset;
  const olderDetails = decode(files.get(older.detail!)!.toString()) as InspectionAsset;
  assert.equal(olderDetails.inspection.dependencyAsset, undefined);
  const name = details.inspection.dependencyAsset!;
  assert.equal([...files.keys()].filter(key => key.startsWith('dependencies/')).length, 1);
  const bytes = files.get(name)!;
  assert.equal(name, `dependencies/${report.subject.id}-${createHash('sha256').update(bytes).digest('hex')}.json`);
  const asset = decode(bytes.toString()) as DependencyAsset;
  const validator = new Ajv2020().compile(dependencySchema);
  assert.ok(validator(asset), JSON.stringify(validator.errors));
  const npm = asset.inputs.find(input => input.path === 'package-lock.json')!;
  assert.deepEqual(npm.packages[0], { name: 'approved', version: '1.0.0', license: 'MIT', licenseKind: 'osi',
    groups: ['dev'], line: 5, endLine: 14, source: 'registry', hasIntegrity: true, installScripts: true,
    deprecated: 'Move to a maintained version' });
  assert.equal(npm.packages[1]?.source, 'git');
  assert.equal(npm.packages[1]?.licenseKind, 'other');
  assert.equal(npm.packages[2]?.source, undefined);
  assert.equal(npm.packages[2]?.hasIntegrity, undefined);
  assert.equal(npm.packages[2]?.installScripts, undefined);
  const composer = asset.inputs.find(input => input.path === 'composer.lock')!;
  assert.deepEqual(composer.packages[0]?.groups, ['packages']);
  assert.equal(composer.packages[0]?.direct, true);
  assert.ok(composer.lockfile?.roots.length);
  assert.ok(composer.lockfile?.edges.length);
  assert.ok(!bytes.includes('fixture-secret'));
  assert.ok(!bytes.includes('fixture-digest'));

  await store.save(report);
  const destination = join(directory, 'export');
  await exportSite(store, destination);
  await exportSite(store, destination);
  assert.deepEqual(await readFile(join(destination, name)), bytes);
});

test('view serves the same asset and recovers counts from an older stored summary header', async t => {
  const { report, store, directory } = await fixture(t);
  await store.save(report);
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
  const [row] = summary.commits;
  assert.deepEqual(row?.dependencies, counts);
  const detail = decode(await (await fetch(address(row!.detail!))).text()) as InspectionAsset;
  const name = detail.inspection.dependencyAsset!;
  const response = await fetch(address(name));
  assert.equal(response.status, 200);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.deepEqual(bytes, (await siteFiles([report])).get(name));
  assert.equal((await fetch(address(name.replace(/-[a-f0-9]{64}/, '-' + '0'.repeat(64))))).status, 404);
  assert.deepEqual(commitSummary(report).dependencies, counts);

  const destination = join(directory, 'export');
  await exportSite(store, destination);
  const exported = await serveExportedSite(destination, 0);
  t.after(exported.close);
  assert.deepEqual(Buffer.from(await (await fetch(new URL(name, exported.url))).arrayBuffer()), bytes);
});
