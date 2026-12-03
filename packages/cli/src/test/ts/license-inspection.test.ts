import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { licenseLockKind, maxLicenseFileBytes } from '@repometry/core/internal/model/license-evidence.js';
import { formats } from '@repometry/lockparse';
import { defaultCli } from './helpers/wasm-plugin.js';
import { legalSummary } from '@repometry/core/internal/model/quality-summary.js';
import { projectReview } from '@repometry/core/internal/usecases/review.js';
import { inspect } from '../../main/ts/compose/inspect.js';
import { loadPlugins } from '../../main/ts/compose/load-plugins.js';
import { readReport } from '@repometry/report/internal/json/validation/report.js';
import { LocalReportStore } from '@repometry/report/internal/json/store/local-store.js';
import { dependencyCounts, dependencyDetails } from '@repometry/report/internal/json/projections/dependencies.js';
import { inspectionAsset } from '@repometry/report/internal/json/projections/inspection-details.js';
import { decodeDependencies, dependencyText, encodeDependencies } from './helpers/dependency-files.js';

const lock = (packages: Record<string, unknown>) => JSON.stringify({ lockfileVersion: 3, packages }, null, 2);
const deps = {
  '': { name: 'project', license: 'UNLICENSED' },
  'node_modules/okay': { version: '1.0.0', license: 'MIT' },
  'node_modules/copyleft': { version: '1.0.0', license: 'GPL-3.0-only' },
  'node_modules/excepted': { version: '2.0.0', license: 'BUSL-1.1' },
  'node_modules/outdated-exception': { version: '2.0.0', license: 'BUSL-1.1' },
  'node_modules/unknown': { version: '1.0.0' },
  'node_modules/tool': { version: '3.0.0', license: 'UNLICENSED', dev: true },
};

async function prepare() {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-license-'));
  return { directory, cleanup: () => rm(directory, { recursive: true, force: true }),
    output: join(directory, '.repometry', 'data'), source: { workingTree: true } as const };
}

test('the Legal host claims every lockfile basename supported by Lockparse', () => {
  for (const { files, id } of formats) {
    for (const file of files) assert.equal(licenseLockKind(file), id === 'composer' ? id : 'native', file);
  }
});

test('an inspection records exact npm checks, exceptions, grade and scope in its store', async t => {
  const { cleanup, ...workspace } = await prepare();
  t.after(cleanup);
  const input = 'deps/npm-shrinkwrap.json';
  await mkdir(join(workspace.directory, 'deps'));
  await writeFile(join(workspace.directory, input), lock(deps));
  const plugins = await loadPlugins([{ use: 'licenses', options: {
    policy: 'permissive',
    exceptions: [{ package: 'excepted@2.0.0', reason: 'Approved for this release.' },
      { package: 'outdated-exception@1.0.0', reason: 'Allowed only for version 1.' }],
  } }], workspace.directory, undefined);
  const report = await inspect({ ...workspace, plugins, ignore: [{ category: 'legal', check: 'unknown-license', reason: 'Waiting on package metadata.' }] });
  const saved = readReport(await new LocalReportStore(workspace.output).read(report.subject));
  assert.deepEqual(saved.findings?.filter(item => item.category === 'legal').map(({ rule, anchor, path }) => [rule, anchor, path]),
    [['denied-license', 'copyleft', input], ['denied-license', 'outdated-exception', input], ['denied-license', 'tool', input]]);
  assert.deepEqual(saved.ignoredFindings?.map(({ finding, reason, matchedRule }) => [finding.anchor, reason, matchedRule, finding.message]), [
    ['excepted', 'Approved for this release.', undefined,
      'excepted@2.0.0 is licensed under BUSL-1.1, which the permissive policy does not allow.'],
    ['unknown', undefined, 0, 'unknown@1.0.0 declares no license.'],
  ]);
  assert.deepEqual(legalSummary(saved), { checked: 6, inputs: 1, grade: 'D', low: 0, medium: 0, high: 3, unknown: 0, deniedLicenses: 3, licenseKinds: { osi: 2, other: 3, unknown: 1 } });
  const inventory = saved.pluginData?.products['repometry.license-dependencies/v2']?.[0]?.value;
  assert.ok(JSON.stringify(inventory).includes('"name":"tool","version":"3.0.0","license":"UNLICENSED","groups":["dev"]'));
  const detail = inspectionAsset(saved).inspection;
  assert.deepEqual(detail.licenseInputs, [{ path: input, checked: 6, unlabelled: 0, ecosystem: 'npm', groups: [{ name: 'prod', count: 5 }, { name: 'dev', count: 1 }],
    licenseKinds: { osi: 2, other: 3, unknown: 1 } }]);
  assert.deepEqual(detail.findings?.find(row => row.anchor === 'tool' && row.category === 'legal')?.groups, ['dev']);
  assert.ok(saved.findings?.some(item => item.category === 'legal' && item.line && item.endLine && item.endLine > item.line));
});

test('the OSI preset checks development dependencies and keeps both license issue counts', async t => {
  const { cleanup, ...workspace } = await prepare();
  t.after(cleanup);
  await writeFile(join(workspace.directory, 'package-lock.json'), lock(deps));
  const plugins = await loadPlugins([{ use: 'licenses', options: { policy: 'osi-approved' } }], workspace.directory, undefined);
  const report = await inspect({ ...workspace, plugins });
  assert.equal(legalSummary(report)?.checked, 6);
  assert.equal(legalSummary(report)?.unknownLicenses, 1);
  assert.equal(legalSummary(report)?.deniedLicenses, 3);
  assert.ok(report.findings?.some(({ rule, anchor, message }) =>
    rule === 'unknown-license' && anchor === 'unknown' && message === 'unknown@1.0.0 declares no license.'));
});

test('the retired dev option says where to switch dependency categories', async t => {
  const { cleanup, directory } = await prepare();
  t.after(cleanup);
  await assert.rejects(loadPlugins([{ use: 'licenses', options: { dev: false } }], directory, undefined),
    /dev option was removed.*Switch categories in the report view/);
});

test('empty lockfile evidence differs from an inspection without a legal input', async t => {
  const { cleanup, ...workspace } = await prepare();
  t.after(cleanup);
  const empty = await inspect(workspace);
  assert.equal(legalSummary(empty), undefined);
  assert.equal(JSON.stringify(empty).includes('"licenses"'), false);
  const saved = readReport(await new LocalReportStore(workspace.output).read(empty.subject));
  assert.deepEqual(dependencyCounts(saved), { total: 0, inputs: 0, withFindings: 0 });
  assert.equal(dependencyDetails(saved), undefined);
  const { dependencyInventoryEmpty, ...legacy } = saved;
  assert.equal(dependencyInventoryEmpty, true);
  assert.equal(dependencyCounts(legacy), undefined);
  await writeFile(join(workspace.directory, 'package-lock.json'), lock({ '': {} }));
  const report = await inspect(workspace);
  assert.deepEqual(legalSummary(report), { checked: 0, inputs: 1, grade: 'A', low: 0, medium: 0, high: 0, unknown: 0, licenseKinds: { osi: 0, other: 0, unknown: 0 } });
});

test('unsupported npm lockfile versions raise an unverified finding without a diagnostic', async t => {
  const { cleanup, ...workspace } = await prepare();
  t.after(cleanup);
  await writeFile(join(workspace.directory, 'package-lock.json'),
    JSON.stringify({ lockfileVersion: 99, dependencies: { dep: { version: '1.0.0' } } }));
  const result = await inspect(workspace);
  assert.equal(result.status, 'complete');
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(result.findings?.filter(item => item.category === 'legal').map(({ rule, level, message }) => [rule, level, message]),
    [['unverified-dependencies', 'low', 'This lockfile has no supported dependency license data. Import an SBOM to check the dependencies.']]);
  assert.deepEqual(legalSummary(result), { checked: 0, inputs: 1, grade: 'B', low: 1, medium: 0, high: 0, unknown: 0, licenseKinds: { osi: 0, other: 0, unknown: 0 } });
});

test('a v1 npm shrinkwrap records installed packages and uses only its adjacent manifest for directness', async t => {
  const { cleanup, ...workspace } = await prepare();
  t.after(cleanup);
  const folder = join(workspace.directory, 'app');
  await mkdir(folder);
  await writeFile(join(workspace.directory, 'package.json'), '{"dependencies":{"hoisted":"1.0.0"}}');
  const text = JSON.stringify({ name: 'project', version: '1.0.0', lockfileVersion: 1, dependencies: {
    dependency: { version: '1.0.0', resolved: 'https://registry.npmjs.org/dependency/-/dependency-1.0.0.tgz', requires: { hoisted: '1.0.0' } },
    hoisted: { version: '1.0.0', resolved: 'hoisted/-/hoisted-1.0.0.tgz' },
    private: { version: '1.0.0', resolved: 'https://registry.example.invalid/private/-/private-1.0.0.tgz' },
  } }, null, 2);
  await writeFile(join(folder, 'npm-shrinkwrap.json'), text);
  const withoutManifest = await inspect(workspace);
  const oldInput = dependencyDetails(withoutManifest)?.inputs[0];
  assert.ok(oldInput);
  assert.ok(oldInput.lockfile?.losses.includes('direct'));
  assert.ok(oldInput.packages.every(({ direct }) => direct === undefined));

  await writeFile(join(folder, 'package.json'), '{"dependencies":{"dependency":"1.0.0"}}');
  const report = await inspect(workspace);
  const saved = readReport(await new LocalReportStore(workspace.output).read(report.subject));
  const input = dependencyDetails(saved)?.inputs.find(input => input.path === 'app/npm-shrinkwrap.json');
  assert.ok(input);
  assert.deepEqual(input.lockfile, { format: 'npm-1', ecosystem: 'npm', roots: ['0'], edges: [
    { from: '0', to: '1' }, { from: '1', to: '2' },
  ], losses: ['licenses'] });
  assert.equal(input.unverified, true);
  assert.deepEqual(input.packages.map(({ name, direct, source }) => [name, direct, source]), [
    ['dependency', true, 'registry'], ['hoisted', false, undefined], ['private', false, 'url'],
  ]);
  assert.match(text.split('\n')[input.packages[0]!.line - 1]!, /"dependency": \{/);
  assert.ok(report.findings?.some(({ rule }) => rule === 'unverified-dependencies'));
});

test('unclassified and overlong declarations produce actionable medium findings and bounded report data', async t => {
  const { cleanup, ...workspace } = await prepare();
  t.after(cleanup);
  const atLimit = 'MIT' + ' '.repeat(247) + 'OR MIT';
  assert.equal(atLimit.length, 256);
  const overlong = 'MIT OR '.repeat(5000) + 'MIT';
  await writeFile(join(workspace.directory, 'package-lock.json'), lock({
    'node_modules/accepted': { license: 'CC-BY-3.0' },
    'node_modules/at-limit': { license: atLimit },
    'node_modules/overlong': { version: '1.0.0', license: overlong },
    'node_modules/unclassified': { version: '1.0.0', license: 'BSD-2-Clause-Views' },
    'node_modules/denied': { version: '1.0.0', license: 'BUSL-1.1' },
  }));
  const plugins = await loadPlugins([{ use: 'licenses', options: { policy: 'permissive' } }], workspace.directory, undefined);
  const report = await inspect({ ...workspace, plugins });
  const saved = readReport(await new LocalReportStore(workspace.output).read(report.subject));
  assert.deepEqual(saved.findings?.filter(item => item.category === 'legal').map(({ rule, level, message }) => [rule, level, message]), [
    ['unknown-license', 'medium', 'overlong@1.0.0 declares a license expression longer than 256 characters.'],
    ['unknown-license', 'medium', 'unclassified@1.0.0 declares BSD-2-Clause-Views, which the permissive policy could not classify. Add the unclassified SPDX identifier to allow or deny.'],
    ['denied-license', 'high', 'denied@1.0.0 is licensed under BUSL-1.1, which the permissive policy does not allow.'],
  ]);
  const dependencyData = JSON.stringify(saved.pluginData?.products['repometry.license-dependencies/v2']);
  assert.ok(dependencyData.includes('"name":"at-limit","license":"' + atLimit + '"'));
  assert.ok(dependencyData.includes('"name":"overlong","version":"1.0.0","groups":["prod"]'));
  assert.ok(dependencyData.includes('"overlongLicense":true'));
  assert.ok(!dependencyData.includes(overlong));
});

test('a lockfile above the ordinary text limit is still checked using its own limit', async t => {
  const { cleanup, ...workspace } = await prepare();
  t.after(cleanup);
  const large = lock({ 'node_modules/example': { version: '1.0.0', license: 'MIT', filler: ' '.repeat(1024 * 1024) } });
  await writeFile(join(workspace.directory, 'package-lock.json'), large);
  const report = await inspect(workspace);
  assert.equal(legalSummary(report)?.checked, 1);
  assert.equal(legalSummary(report)?.grade, 'A');
  assert.equal(legalSummary(await inspect({ ...workspace, exclude: ['package-lock.json'] })), undefined);
});

test('a review gates a new denied dependency and matches existing findings across a version change', async t => {
  const { cleanup, ...workspace } = await prepare();
  t.after(cleanup);
  const base = await inspect(workspace);
  const path = 'package-lock.json';
  await writeFile(join(workspace.directory, path), lock({ 'node_modules/example': { version: '1.0.0', license: 'BUSL-1.1' } }));
  const head = await inspect(workspace);
  const common = {
    base, head, requestedBase: 'base', coverage: null, settingsChanged: false,
    sources: { base: { line: () => undefined }, head: { line: () => undefined } },
    changes: { files: [{ path, previous: null, added: [{ first: 1, last: 10 }], removed: [], whole: false, hunks: [] }] },
  };
  const review = projectReview({}, common);
  assert.equal(review.issueGate.status, 'failed');
  assert.equal(review.issues.filter(({ finding }) => finding.category === 'legal').length, 1);
  await writeFile(join(workspace.directory, path), lock({ 'node_modules/example': { version: '2.0.0', license: 'BUSL-1.1' } }));
  const bumped = projectReview({}, { ...common, base: head, head: await inspect(workspace),
    changes: { files: [{ ...common.changes.files[0]!, previous: path, removed: [{ first: 1, last: 10 }] }] } });
  assert.equal(bumped.issueGate.status, 'passed');
  assert.equal(bumped.issues.find(({ finding }) => finding.category === 'legal')?.effect, 'touched');
});

test('Composer and lockfiles without license fields get measured and unverified results respectively', async t => {
  const { cleanup, ...workspace } = await prepare();
  t.after(cleanup);
  await writeFile(join(workspace.directory, 'composer.lock'), JSON.stringify({
    packages: [
      { name: 'vendor/choice', version: '2.0.0', license: ['GPL-3.0-only', 'MIT'] },
      { name: 'vendor/internal', version: '1.0.0', license: ['proprietary'], source: { type: 'git' },
        dist: { type: 'zip', url: 'https://example.invalid/archive.zip' }, 'notification-url': 'https://packagist.org/downloads/' },
    ],
    'packages-dev': [{ name: 'vendor/dev', version: '1.0.0', license: ['UNLICENSED'] }],
  }, null, 2));
  await writeFile(join(workspace.directory, 'Cargo.lock'), 'version = 4\n\n[[package]]\nname = "dep"\nversion = "1.0.0"\nsource = "registry+https://example.invalid/index"\n');
  await writeFile(join(workspace.directory, 'go.sum'), '');
  const report = await inspect(workspace);
  const findings = report.findings?.filter(item => item.category === 'legal') ?? [];
  assert.deepEqual(findings.map(({ path, rule, anchor }) => [path, rule, anchor]),
    [['Cargo.lock', 'unverified-dependencies', '(file)'], ['composer.lock', 'denied-license', 'vendor/internal'],
      ['composer.lock', 'denied-license', 'vendor/dev']]);
  assert.deepEqual(legalSummary(report), { checked: 4, inputs: 2, grade: 'D', low: 1, medium: 0, high: 2, unknown: 0, deniedLicenses: 2, licenseKinds: { osi: 1, other: 2, unknown: 1 } });
  assert.deepEqual(findings.find(row => row.anchor === 'vendor/dev')?.groups, ['packages-dev']);
  assert.deepEqual(inspectionAsset(report).inspection.licenseInputs?.find(row => row.path === 'composer.lock')?.groups,
    [{ name: 'packages', count: 2 }, { name: 'packages-dev', count: 1 }]);
  const composer = dependencyDetails(report)?.inputs.find(input => input.path === 'composer.lock');
  assert.deepEqual(composer?.facts, ['license']);
  assert.deepEqual(composer?.packages.map(({ name, license, source }) => [name, license, source]), [
    ['vendor/choice', 'GPL-3.0-only OR MIT', undefined], ['vendor/internal', 'proprietary', 'registry'], ['vendor/dev', 'UNLICENSED', undefined],
  ]);
});

test('a lockfile format without licenses emits one finding even when it includes many dependencies', async t => {
  const { cleanup, ...workspace } = await prepare();
  t.after(cleanup);
  const locks = {
    'Cargo.lock': '[[package]]\nname = "lib-one"\nversion = "1.0"\n\n[[package]]\nname = "lib-two"\nversion = "2.0"\nsource = "registry+https://example.invalid/index"\n',
    'go.sum': 'example.com/pkg v1.0.0 h1:1234=\nexample.com/pkg v1.0.0/go.mod h1:4567=\n',
    'Gemfile.lock': 'GEM\n  specs:\n    rack (2.0.0)\n\nDEPENDENCIES\n  rack\n',
    'poetry.lock': '[[package]]\nname = "requests"\n',
    'Pipfile.lock': '{"default":{"requests":{"version":"==2.0.0"}},"develop":{}}',
    'pnpm-lock.yaml': 'lockfileVersion: 9\npackages:\n  dep@1.0.0:\n    resolution: {}\n',
    'yarn.lock': '__metadata:\n  version: 8\n\n"dep@npm:^1.0.0":\n  version: 1.0.0\n',
    'uv.lock': 'version = 1\n[[package]]\nname = "requests"\nsource = { registry = "https://example.invalid/simple" }\n',
  };
  await Promise.all(Object.entries(locks).map(([name, contents]) => writeFile(join(workspace.directory, name), contents)));
  const report = await inspect(workspace);
  const findings = report.findings?.filter(row => row.category === 'legal') ?? [];
  assert.deepEqual(findings.map(row => row.path).sort(), Object.keys(locks).sort());
  assert.ok(findings.every(row => row.rule === 'unverified-dependencies' && row.level === 'low'));
  assert.deepEqual(legalSummary(report), { checked: 2, inputs: 8, grade: 'B', low: 8, medium: 0, high: 0, unknown: 0, licenseKinds: { osi: 0, other: 0, unknown: 2 } });
});

test('Go and Composer carry scoped lock graphs and explain the chain that introduced a denied license', async t => {
  const { cleanup, ...workspace } = await prepare();
  t.after(cleanup);
  await Promise.all([
    writeFile(join(workspace.directory, 'go.mod'), 'module example.com/root\n\nrequire example.com/lib v1.0.0 // indirect\n'),
    writeFile(join(workspace.directory, 'go.sum'), 'example.com/lib v1.0.0 h1:1234=\n'),
    writeFile(join(workspace.directory, 'composer.json'), JSON.stringify({ name: 'example/root', require: { 'example/a': '^1' } })),
    writeFile(join(workspace.directory, 'composer.lock'), JSON.stringify({ packages: [
      { name: 'example/a', version: '1.0.0', license: ['MIT'], require: { 'example/b': '^2' } },
      { name: 'example/b', version: '2.0.0', license: ['GPL-3.0-only'] },
    ] }, null, 2)),
  ]);
  const plugins = await loadPlugins([{ use: 'licenses', options: { policy: 'permissive' } }], workspace.directory, undefined);
  const report = await inspect({ ...workspace, plugins });
  const saved = readReport(await new LocalReportStore(workspace.output).read(report.subject));
  const licenses = saved.findings?.filter(row => row.category === 'legal') ?? [];
  assert.equal(licenses.length, 2);
  assert.match(licenses.find(row => row.path === 'composer.lock')?.message ?? '', /brought in by example\/a@1\.0\.0 → example\/b@2\.0\.0/);
  assert.equal(licenses.find(row => row.path === 'go.mod')?.message,
    'No license data for 1 go dependency in this lockfile. Run go mod download, or import an SBOM, to check the licenses.');
  const detail = inspectionAsset(saved).inspection.licenseInputs;
  assert.deepEqual(detail?.map(({ path, checked, ecosystem, groups }) => ({ path, checked, ecosystem, groups })), [
    { path: 'composer.lock', checked: 2, ecosystem: 'Composer', groups: [{ name: 'packages', count: 2 }] },
    { path: 'go.mod', checked: 1, ecosystem: 'Go', groups: [{ name: 'indirect', count: 1 }] },
  ]);
  assert.deepEqual(dependencyDetails(saved)?.inputs.find(input => input.path === 'go.mod')?.facts, ['direct', 'integrity']);
  const graph = saved.pluginData?.products['repometry.license-dependencies/v2']?.[0]?.value;
  assert.match(JSON.stringify(graph), /"id":"pkg:golang\/example\.com\/lib@v1\.0\.0","direct":false,"source":"unknown","integrity":"h1:1234="/);
  const withoutManifest = await inspect({ ...workspace, plugins, exclude: ['go.mod', 'composer.json'] });
  assert.equal(withoutManifest.findings?.some(row => row.path === 'go.sum'), true);
  assert.equal(withoutManifest.findings?.some(row => row.path === 'go.mod'), false);
  assert.equal(withoutManifest.findings?.some(row => row.message.includes('brought in by')), false);
  const inputs = dependencyDetails(withoutManifest)?.inputs;
  assert.equal(inputs?.find(input => input.path === 'go.sum')?.ecosystem, 'Go');
  assert.equal(inputs?.find(input => input.path === 'composer.lock')?.ecosystem, 'Composer');
});

test('Go dependency licenses use matching local cache entries and preserve their provenance in the report', async t => {
  const { cleanup, ...workspace } = await prepare();
  t.after(cleanup);
  const cache = await mkdtemp(join(tmpdir(), 'repometry-go-cache-'));
  t.after(() => rm(cache, { recursive: true, force: true }));
  const previousCache = process.env.GOMODCACHE;
  process.env.GOMODCACHE = cache;
  t.after(() => {
    if (previousCache === undefined) delete process.env.GOMODCACHE;
    else process.env.GOMODCACHE = previousCache;
  });
  const hash = 'h1:' + Buffer.alloc(32, 1).toString('base64');
  const wrongHash = 'h1:' + Buffer.alloc(32, 2).toString('base64');
  const mit = await readFile(join('..', '..', 'LICENSE'));
  const modules = [
    { name: 'example.com/Upper/Mod', version: 'v1.2.3-RC1', escaped: 'example.com/!upper/!mod', escapedVersion: 'v1.2.3-!r!c1', sum: hash, text: mit },
    { name: 'example.com/mismatch', version: 'v1.2.3', escaped: 'example.com/mismatch', escapedVersion: 'v1.2.3', sum: wrongHash, text: mit },
    { name: 'example.com/unknown', version: 'v1.2.3', escaped: 'example.com/unknown', escapedVersion: 'v1.2.3', sum: hash, text: 'Unknown license terms' },
  ] as const;
  for (const { escaped, escapedVersion, sum, text } of modules) {
    const versions = join(cache, 'cache', 'download', escaped, '@v');
    const unpacked = join(cache, escaped + '@' + escapedVersion);
    await mkdir(versions, { recursive: true });
    await mkdir(join(unpacked, 'nested'), { recursive: true });
    await writeFile(join(versions, escapedVersion + '.ziphash'), sum + '\n');
    await writeFile(join(unpacked, 'LICENSE'), text);
    await writeFile(join(unpacked, 'nested', 'LICENSE'), mit);
  }
  await writeFile(join(workspace.directory, 'go.mod'), 'module example.com/root\n\nrequire (\n'
    + modules.map(({ name, version }, index) => '  ' + name + ' ' + version + (index ? ' // indirect' : '')).join('\n') + '\n)\n');
  await writeFile(join(workspace.directory, 'go.sum'), modules.map(({ name, version }) => name + ' ' + version + ' ' + hash).join('\n') + '\n');
  const plugins = await loadPlugins([{ use: 'licenses', options: { deny: ['MIT'] } }], workspace.directory, undefined);
  const report = await inspect({ ...workspace, plugins });
  const saved = readReport(await new LocalReportStore(workspace.output).read(report.subject));
  const asset = dependencyDetails(saved);
  assert.ok(asset);
  const encoded = dependencyText(encodeDependencies(asset));
  const input = decodeDependencies(encodeDependencies(asset)).inputs[0];
  assert.ok(input);
  assert.equal(input.path, 'go.mod');
  assert.deepEqual(input.facts, ['direct', 'integrity', 'license']);
  assert.deepEqual(input.packages.map(({ name, direct, groups, license, licenseSource }) => [name, direct, groups, license, licenseSource]), [
    ['example.com/Upper/Mod', true, [], 'MIT', 'go-module-cache'],
    ['example.com/mismatch', false, ['indirect'], undefined, undefined],
    ['example.com/unknown', false, ['indirect'], undefined, 'go-module-cache'],
  ]);
  assert.equal(input.lockfile?.edges.length, modules.length);
  assert.ok(!encoded.includes(hash) && !encoded.includes(cache));
  const findings = saved.findings?.filter(({ category }) => category === 'legal') ?? [];
  assert.equal(findings.length, 3);
  assert.equal(findings.find(({ rule }) => rule === 'unverified-dependencies')?.message,
    'No license data for 1 go dependency in this lockfile. Run go mod download, or import an SBOM, to check the licenses.');
  assert.equal(findings.find(({ rule }) => rule === 'denied-license')?.message,
    'example.com/Upper/Mod@v1.2.3-RC1 is licensed under MIT, which the open-source policy does not allow.');
  assert.match(findings.find(({ rule }) => rule === 'unknown-license')?.message ?? '', /no recognized license text in the Go module cache/);
});

test('lockfile companions remain available outside declared project-license workspaces', async t => {
  const { cleanup, ...workspace } = await prepare();
  t.after(cleanup);
  const directory = join(workspace.directory, 'samples', 'tool');
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'pyproject.toml'),
    '[project]\nname = "tool"\nversion = "1.0"\nlicense = "MIT"\ndependencies = ["dep"]\n');
  await writeFile(join(directory, 'pdm.lock'),
    '[metadata]\nlock_version = "4.5.0"\ngroups = ["default"]\n[[package]]\nname = "dep"\nversion = "1.0"\ngroups = ["default"]\n');
  const report = await inspect(workspace);
  assert.deepEqual(report.findings?.filter(({ category }) => category === 'legal').map(({ rule, path }) => [rule, path]),
    [['unverified-dependencies', 'samples/tool/pdm.lock']]);
  const inventory = report.pluginData?.products['repometry.license-dependencies/v2']?.[0]?.value;
  assert.match(JSON.stringify(inventory), /"roots":\["pkg:pypi\/tool@1\.0"\]/);
  assert.match(JSON.stringify(inventory), /"id":"pkg:pypi\/dep@1\.0","direct":true/);
});

test('a pnpm lockfile lists its packages, links and dev split, and asks for license evidence', async t => {
  const { cleanup, ...workspace } = await prepare();
  t.after(cleanup);
  await Promise.all([
    writeFile(join(workspace.directory, 'package.json'), JSON.stringify({ name: 'app', dependencies: { a: '^1' }, devDependencies: { d: '^1' } })),
    writeFile(join(workspace.directory, 'pnpm-lock.yaml'), [
      "lockfileVersion: '9.0'", '', 'importers:', '', '  .:', '    dependencies:', '      a:', '        specifier: ^1', '        version: 1.0.0',
      '    devDependencies:', '      d:', '        specifier: ^1', '        version: 1.0.0', '', 'packages:', '',
      '  a@1.0.0:', '    resolution: {integrity: sha512-aaaa}', '', '  b@2.0.0:', '    resolution: {integrity: sha512-bbbb}', '',
      '  d@1.0.0:', '    resolution: {integrity: sha512-dddd}', '', 'snapshots:', '', '  a@1.0.0:', '    dependencies:', '      b: 2.0.0', '',
      '  b@2.0.0: {}', '', '  d@1.0.0: {}', ''].join('\n')),
  ]);
  const report = await inspect(workspace);
  const pnpm = dependencyDetails(report)?.inputs.find(input => input.path === 'pnpm-lock.yaml');
  assert.deepEqual(pnpm?.packages.map(({ name, version, direct, groups }) => [name, version, direct, groups]),
    [['a', '1.0.0', true, []], ['b', '2.0.0', false, []], ['d', '1.0.0', true, ['dev']]]);
  assert.ok(pnpm?.facts.includes('edges') && pnpm.facts.includes('direct') && !pnpm.facts.includes('license'));
  assert.deepEqual(report.findings?.filter(row => row.rule === 'unverified-dependencies').map(({ rule, path, message }) => [rule, path, message]),
    [['unverified-dependencies', 'pnpm-lock.yaml', 'No license data for 3 npm dependencies in this lockfile. Import an SBOM to check the licenses.']]);
});

test('lockfiles in test fixture folders are not the project dependencies', async t => {
  const { cleanup, ...workspace } = await prepare();
  t.after(cleanup);
  const lock = '# yarn lockfile v1\n\n"dep@^1.0.0":\n  version "1.0.0"\n  resolved "https://registry.yarnpkg.com/dep/-/dep-1.0.0.tgz"\n';
  const folders = ['test/fixtures/app', 'src/__fixtures__', 'internal/testdata'];
  await Promise.all(folders.map(async folder => {
    await mkdir(join(workspace.directory, folder), { recursive: true });
    await writeFile(join(workspace.directory, folder, 'yarn.lock'), lock);
  }));
  const report = await inspect(workspace);
  assert.equal(dependencyDetails(report)?.inputs.length ?? 0, 0);
  assert.equal(report.findings?.some(({ category }) => category === 'legal'), false);
});

test('root entries and metadata alone do not imply unverified dependencies', async t => {
  const { cleanup, ...workspace } = await prepare();
  t.after(cleanup);
  await Promise.all([
    writeFile(join(workspace.directory, 'Cargo.lock'), 'version = 4\n[[package]]\nname = "root"\nversion = "1.0"\n'),
    writeFile(join(workspace.directory, 'uv.lock'), 'version = 1\n[[package]]\nname = "root"\nsource = { virtual = "." }\n'),
    writeFile(join(workspace.directory, 'yarn.lock'), '__metadata:\n  version: 8\n"root@workspace:.":\n  version: 0.0.0\n'),
  ]);
  const report = await inspect(workspace);
  assert.equal(legalSummary(report), undefined);
  assert.equal(report.findings?.some(({ category }) => category === 'legal'), false);
});

test('explicit SBOM evidence overrides lockfiles, records its format and locates findings by entry', async t => {
  const { cleanup, ...workspace } = await prepare();
  t.after(cleanup);
  const bom = join(workspace.directory, 'bom.json');
  await writeFile(bom, JSON.stringify({ bomFormat: 'CycloneDX', specVersion: '1.6', components: [
    { name: 'listed', version: '1', licenses: [{ expression: 'BUSL-1.1' }] },
  ] }, null, 2));
  await writeFile(join(workspace.directory, 'package-lock.json'), lock({ 'node_modules/lock-only': { license: 'BUSL-1.1' } }));
  await writeFile(join(workspace.directory, 'Cargo.lock'), '[[package]]\nname = "dep"\nsource = "registry+https://example.invalid/index"\n');
  const report = await inspect({ ...workspace, licenseInputs: [{ format: 'cyclonedx', file: bom }] });
  assert.deepEqual(report.findings?.filter(item => item.category === 'legal').map(({ anchor, path, line }) => [anchor, path, line]),
    [['listed', 'bom.json', 5]]);
  assert.equal(legalSummary(report)?.checked, 1);
  assert.deepEqual(report.appliedConfig.licenseImports, ['cyclonedx']);
  assert.equal(inspectionAsset(report).inspection.licenseInputs?.[0]?.ecosystem, 'Unknown');
  assert.equal(dependencyDetails(report)?.inputs[0]?.ecosystem, 'Unknown');
});

test('invalid SBOM reports a diagnostic and old lockfile evidence stays unused', async t => {
  const { cleanup, ...workspace } = await prepare();
  t.after(cleanup);
  const bad = join(workspace.directory, 'invalid.spdx.json');
  await writeFile(bad, '{"spdxVersion":"SPDX-3.0"}');
  await writeFile(join(workspace.directory, 'package-lock.json'), lock({ 'node_modules/lock-only': { license: 'BUSL-1.1' } }));
  const result = await inspect({ ...workspace, licenseInputs: [{ format: 'spdx', file: bad }] });
  assert.equal(result.status, 'partial');
  assert.equal(legalSummary(result), undefined);
  assert.ok(result.diagnostics.some(row => row.path === 'invalid.spdx.json' && row.message.includes('SPDX 2.3')));
});

test('an SBOM above 64 MiB records a diagnostic without scanning lockfiles', async t => {
  const { cleanup, ...workspace } = await prepare();
  t.after(cleanup);
  const bom = join(workspace.directory, 'large.bom.json');
  await writeFile(bom, '{}');
  await truncate(bom, maxLicenseFileBytes + 1);
  await writeFile(join(workspace.directory, 'package-lock.json'), lock({ 'node_modules/lock-only': { license: 'BUSL-1.1' } }));
  const report = await inspect({ ...workspace, licenseInputs: [{ format: 'cyclonedx', file: bom }] });
  assert.equal(report.status, 'partial');
  assert.equal(legalSummary(report), undefined);
  assert.ok(report.diagnostics.some(item => item.path === 'large.bom.json' && /64 MiB/.test(item.message)));
});

test('analyze accepts SBOM evidence from the command line or the repository configuration', async t => {
  const { cleanup, ...workspace } = await prepare();
  t.after(cleanup);
  await writeFile(join(workspace.directory, 'bom.json'), JSON.stringify({ spdxVersion: 'SPDX-2.3', packages: [
    { SPDXID: 'SPDXRef-dependency', name: 'dep', licenseDeclared: 'MIT' },
  ] }));
  await writeFile(join(workspace.directory, 'repometry.config.json'), JSON.stringify({ imports: ['spdx=bom.json'] }));
  for (const args of [[], ['--no-config', '--import', 'spdx=bom.json']]) {
    const result = spawnSync(process.execPath, [defaultCli, 'analyze', '--working-tree', '--repo', workspace.directory,
      '--store', workspace.output, ...args], { cwd: workspace.directory, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).legal, { checked: 1, inputs: 1, grade: 'A', low: 0, medium: 0, high: 0, unknown: 0, licenseKinds: { osi: 1, other: 0, unknown: 0 } });
  }
});
