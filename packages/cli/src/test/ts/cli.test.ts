import { decodeViewerSummary } from '@repometry/report/internal/json/wire/viewer-summary.js';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, posix } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from '@babel/parser';
import { traverseFast } from '@babel/types';
import { Ajv2020 } from 'ajv/dist/2020.js';
import metricCatalog from '@repometry/report/internal/schemas/metric-catalog-v1.schema.json' with { type: 'json' };
import inspectionV7 from '@repometry/report/internal/schemas/viewer-inspection-v7.schema.json' with { type: 'json' };
import inspectionV1 from '@repometry/report/internal/schemas/viewer-inspection-v1.schema.json' with { type: 'json' };
import summaryV1 from '@repometry/report/internal/schemas/repository-summary-v1.schema.json' with { type: 'json' };
import compactV1 from '@repometry/report/internal/schemas/compact-json-v1.schema.json' with { type: 'json' };
import fileMetricsV1 from '@repometry/report/internal/schemas/file-metrics-v1.schema.json' with { type: 'json' };
import reportV2 from '@repometry/report/internal/schemas/report-v2.schema.json' with { type: 'json' };
import { fileTypesById } from '@repometry/report/internal/json/projections/file-types.js';
import { definitions } from '@repometry/core/internal/model/measurement.js';
import { qualitySummary } from '@repometry/core/internal/model/quality-summary.js';
import { defaultSourceExclusions, generatedSourcePolicy } from '@repometry/core/internal/profile/exclusions.js';
import { babelProvider } from '@repometry/language-javascript/internal/bundled.js';
import { reportSchema } from '@repometry/report/internal/json/validation/report.js';
import type { Report } from '@repometry/report/internal/json/validation/report.js';
import { LocalReportStore } from '@repometry/report/internal/json/store/local-store.js';
import { unpackJson } from '@repometry/report/internal/json/wire/compact-json.js';
import type { RepositorySummary } from '@repometry/report/internal/json/wire/summary-model.js';
import { inspectionDecoder } from '@repometry/report/internal/json/wire/inspection-delta.js';
import { defaultCli as cli } from './helpers/wasm-plugin.js';

const dockerfileSyntax = fileTypesById.get('dockerfile')!.syntax!;

const jsSyntax = babelProvider.providesLanguages[0]!.syntax;

test('local profile ignores findings without dropping their evidence or modifying source metrics', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'repometry-ignore-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, '.repometry'));
  await mkdir(join(dir, 'src'));
  await writeFile(join(dir, 'src', 'adapter.js'), 'export const adapter = (a,b,c,d,e,f) => [a,b,c,d,e,f];\n');
  const ignore = [{ path: ['bin/**', 'src/**'], category: 'maintainability', plugin: 'repometry', check: 'function-parameters', reason: 'Existing interface' }];
  await writeFile(join(dir, 'repometry.config.json'), JSON.stringify({ ignore }));
  const scan = invoke(dir, ['analyze', '--working-tree']);
  assert.equal(scan.status, 0, scan.stderr);
  const id = JSON.parse(scan.stdout).subject.id as string;
  const read = () => JSON.parse(invoke(dir, ['show', id]).stdout) as Report;
  const filtered = read();
  assert.deepEqual(filtered.appliedConfig.findingIgnore, [{ tool: 'repometry', rule: 'function-parameters',
    path: ['bin/**', 'src/**'], reason: 'Existing interface', category: 'maintainability' }]);
  assert.deepEqual(filtered.findings, []);
  assert.equal(filtered.ignoredFindings?.[0]?.matchedRule, 0);
  assert.equal(filtered.ignoredFindings?.[0]?.finding.rule, 'function-parameters');
  assert.equal(qualitySummary(filtered).maintainability?.effortMinutes, 0);
  const unfiltered = invoke(dir, ['analyze', '--working-tree', '--no-config']);
  assert.equal(unfiltered.status, 0, unfiltered.stderr);
  const original = read();
  assert.equal(original.findings?.[0]?.rule, 'function-parameters');
  assert.equal(original.ignoredFindings, undefined);
  assert.ok((qualitySummary(original).maintainability?.effortMinutes ?? 0) > 0);
  assert.deepEqual(filtered.measurements, original.measurements);
});

test('packaged entry point saves and reads an inspection and atomically replaces its applied config', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'repometry-command-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'index.tsx'), 'export function pick(flag: boolean) {\n  function nested(x: boolean) { return x ? 1 : 0; }\n  return flag && <span>{nested(flag)}</span>;\n}\n');
  await writeFile(join(dir, 'unit.info'), 'SF:index.tsx\nDA:2,0\nDA:3,8\nend_of_record');
  await writeFile(join(dir, 'integration.info'), 'SF:index.tsx\nDA:2,1\nend_of_record\n');

  const first = invoke(dir, ['analyze', '--working-tree', '--import', 'lcov=unit.info', '--import', 'lcov=integration.info']);
  assert.equal(first.status, 0, first.stderr);
  const summary = JSON.parse(first.stdout) as Pick<Report, 'subject' | 'scope'>;
  assert.deepEqual(summary.scope, { files: 1, parsed: 1 });
  const id = summary.subject.id;
  const result = invoke(dir, ['show', id]);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout) as Report;
  assert.equal(report.schema, reportSchema);
  const complexity = report.measurements.filter(item => item.definition === definitions.complexity);
  assert.deepEqual(complexity.map(item => [item.name, item.value]).sort(), [['pick', 2], ['pick.nested', 2]]);
  const coverage = report.measurements.find(item => item.definition === definitions.coverage && item.target === 'repository');
  assert.deepEqual(coverage, { definition: definitions.coverage, target: 'repository', covered: 2, total: 2, value: 1 });
  const coverageInput = report.appliedConfig.coverage as { inputDigest: string; inputDigests: string[] };
  assert.equal(coverageInput.inputDigests.length, 2);
  assert.ok(coverageInput.inputDigests.every(digest => /^[a-f0-9]{64}$/.test(digest)));
  const reverse = invoke(dir, ['analyze', '--working-tree', '--import', 'lcov=integration.info', '--import', 'lcov=unit.info']);
  assert.equal(reverse.status, 0, reverse.stderr);
  const reversed = JSON.parse(invoke(dir, ['show', id]).stdout) as Report;
  assert.deepEqual(reversed.appliedConfig.coverage, coverageInput);

  const second = invoke(dir, ['analyze', '--working-tree']);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(JSON.parse(second.stdout).subject.id, id);
  const replaced = JSON.parse(invoke(dir, ['show', id]).stdout) as Report;
  assert.equal(replaced.appliedConfig.coverage, null);
  assert.ok(replaced.measurements.every(item => item.definition !== definitions.coverage));
  assert.equal(JSON.parse(invoke(dir, ['history']).stdout).inspections.length, 1);

  const saved = join(dir, '.repometry', 'working-trees', id, 'report.json');
  await writeFile(saved, JSON.stringify({ ...replaced, schema: 'urn:repometry:schema:report:999' }));
  const invalid = invoke(dir, ['show', id]);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /Unsupported or missing report schema/);
});

test('individual parse failures and unmapped LCOV files are visible in a saved partial report', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'repometry-partial-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'ok.mjs'), 'export function f() { return true; }\n');
  await writeFile(join(dir, 'broken.ts'), 'export function invalid( {');
  await writeFile(join(dir, 'coverage.info'), 'SF:missing.js\nDA:10,1\nend_of_record\nSF:ok.mjs\nDA:10,1\nend_of_record\n');

  const result = invoke(dir, ['analyze', '--working-tree', '--import', 'lcov=coverage.info']);
  assert.equal(result.status, 2, result.stderr);
  const id = JSON.parse(result.stdout).subject.id as string;
  const report = JSON.parse(invoke(dir, ['show', id]).stdout) as Report;
  assert.deepEqual(report.scope, { files: 2, parsed: 1 });
  assert.ok(report.measurements.some(item => item.path === 'ok.mjs'));
  assert.ok(report.diagnostics.some(item => item.path === 'broken.ts' && item.state === 'failed'));
  assert.ok(report.diagnostics.some(item => item.path === 'broken.ts' && item.state === 'blocked'));
  assert.ok(report.diagnostics.some(item => item.path === 'missing.js' && item.state === 'partial'));
  assert.ok(report.diagnostics.some(item => item.path === 'ok.mjs' && item.state === 'partial'));
  assert.equal(report.measurements.find(item => item.definition === definitions.coverage)?.value, null);
});

test('typed exclusions replace configured exclusions and apply to source files and LCOV', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'repometry-profile-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const path of ['.yarn/releases', '.yarn-tools', 'packages/app/vendor']) {
    await mkdir(join(dir, path), { recursive: true });
  }
  const included = '.yarn-tools/helper.js';
  const configuredOnly = 'profile-only.js';
  const excluded = ['.yarn/releases/yarn.cjs', 'packages/app/vendor/runtime.js', 'extra bundle.js'];
  await writeFile(join(dir, included), 'export function helper() { return 1; }\n');
  for (const path of excluded) await writeFile(join(dir, path), 'export function invalid( {\n');
  await writeFile(join(dir, configuredOnly), 'export const kept = true;\n');
  await writeFile(join(dir, 'profile.json'), JSON.stringify({ exclude: ['./.yarn/releases/', '**/vendor', 'extra bundle.js', configuredOnly] }));
  await writeFile(join(dir, 'coverage.info'), [
    `SF:${included}\nDA:1,1\nend_of_record\n`,
    ...excluded.map(path => `SF:${path}\nDA:999,0\nend_of_record\n`),
  ].join(''));

  const configured = invoke(dir, ['analyze', '--working-tree', '--config', 'profile.json']);
  assert.equal(configured.status, 0, configured.stderr);
  assert.deepEqual(JSON.parse(configured.stdout).scope, { files: 1, parsed: 1 });
  // The same configuration given as JSON instead of a path.
  const inline = invoke(dir, ['analyze', '--working-tree', '--config', await readFile(join(dir, 'profile.json'), 'utf8')]);
  assert.equal(inline.status, 0, inline.stderr);
  assert.deepEqual(JSON.parse(inline.stdout).scope, { files: 1, parsed: 1 });
  const broken = invoke(dir, ['analyze', '--working-tree', '--config', ' { "exclude": [42] }']);
  assert.equal(broken.status, 1);
  assert.match(broken.stderr, /^repometry: --config: Profile exclude\/0 must be a string/m);
  const unparsable = invoke(dir, ['analyze', '--working-tree', '--config', '{ "exclude": ']);
  assert.equal(unparsable.status, 1);
  assert.match(unparsable.stderr, /^repometry: --config: /m);
  const result = invoke(dir, ['analyze', '--working-tree', '--config', 'profile.json',
    '--exclude', '.yarn/releases', '--exclude', '**/vendor', '--exclude', 'extra bundle.js', '--import', 'lcov=coverage.info']);
  assert.equal(result.status, 0, result.stderr);
  const { subject } = JSON.parse(result.stdout) as Pick<Report, 'subject'>;
  const report = JSON.parse(invoke(dir, ['show', subject.id]).stdout) as Report;
  assert.deepEqual(report.scope, { files: 2, parsed: 2 });
  assert.deepEqual(report.diagnostics, []);
  assert.deepEqual(report.appliedConfig.source, {
    extensions: ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx', '.vue', '.svelte', '.go', '.py'],
    excludedDirectories: ['.git', '.repometry', 'node_modules', 'target'],
    excludedOutput: '.repometry',
    excludedPaths: ['.yarn/releases', '**/vendor', 'extra bundle.js'],
    defaultExclusions: defaultSourceExclusions,
    generatedSourcePolicy,
    generatedExcluded: [],
  });
  assert.deepEqual([...new Set(report.measurements.flatMap(row => row.path === undefined ? [] : [row.path]))], [included, configuredOnly]);
  assert.deepEqual(report.measurements.find(row => row.definition === definitions.coverage && row.target === 'repository'),
    { definition: definitions.coverage, target: 'repository', covered: 1, total: 1, value: 1 });

  const allExcluded = invoke(dir, ['analyze', '--working-tree', '--config', 'profile.json',
    '--exclude', 'extra bundle.js', '--exclude', included, '--exclude', configuredOnly, '--import', 'lcov=coverage.info']);
  assert.equal(allExcluded.status, 0, allExcluded.stderr);
  const securityOnly = JSON.parse(allExcluded.stdout) as Pick<Report, 'scope' | 'status'>;
  assert.deepEqual(securityOnly.scope, { files: 0, parsed: 0 });
  assert.equal(securityOnly.status, 'complete');

  const empty = invoke(dir, ['analyze', '--working-tree', '--config', 'profile.json',
    '--exclude', 'extra bundle.js', '--exclude', included, '--exclude', configuredOnly, '--exclude', 'profile.json', '--exclude', 'coverage.info']);
  assert.equal(empty.status, 0, empty.stderr);
  assert.equal(JSON.parse(empty.stdout).status, 'not-applicable');

  const invalid = invoke(dir, ['analyze', '--working-tree', '--exclude', '../vendor']);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /Profile exclude\/0 must be a repository-relative path or glob/);
});

test('default vendor and generated-source exclusions also filter LCOV', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'repometry-default-exclusions-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const excluded = { '.yarn/releases/yarn.cjs': 'unparseable(', '.pnp.cjs': 'unparseable(', 'third_party/lib.ts': 'unparseable(',
    'packages/app/vendor/runtime.js': 'unparseable(', 'runtime.min.js': 'unparseable(', 'runtime.bundle.js': 'unparseable(',
    'packages/app/runtime-bundle.cjs': 'unparseable(', 'compiler/testdata/invalid.ts': 'unparseable(',
    'dense.js': `export const dense = "${'x'.repeat(1200)}";`,
    'mapped.js': 'export const mapped = 1;\n//# sourceMappingURL=mapped.js.map\n' };
  for (const path of ['.yarn/releases', 'third_party', 'packages/app/vendor', 'compiler/testdata']) await mkdir(join(dir, path), { recursive: true });
  await Promise.all(Object.entries(excluded).map(([path, content]) => writeFile(join(dir, path), content)));
  await writeFile(join(dir, 'index.js'), 'export const source = 1;\n');
  await writeFile(join(dir, 'coverage.info'), ['SF:index.js\nDA:1,1\nend_of_record\n',
    ...Object.keys(excluded).map(path => `SF:${path}\nDA:1,0\nend_of_record\n`)].join(''));
  const result = invoke(dir, ['analyze', '--working-tree', '--import', 'lcov=coverage.info']);
  assert.equal(result.status, 0, result.stderr);
  const { subject } = JSON.parse(result.stdout) as Pick<Report, 'subject'>;
  const report = JSON.parse(invoke(dir, ['show', subject.id]).stdout) as Report;
  assert.deepEqual(report.scope, { files: 1, parsed: 1 });
  assert.deepEqual(report.diagnostics, []);
  assert.deepEqual((report.appliedConfig.source as { generatedExcluded: string[] }).generatedExcluded, ['dense.js', 'mapped.js']);
  assert.deepEqual(report.measurements.find(row => row.definition === definitions.coverage && row.target === 'repository'),
    { definition: definitions.coverage, target: 'repository', covered: 1, total: 1, value: 1 });
});

test('export writes the whole store without working trees and refuses to overwrite an existing site', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'repometry-export-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sha = 'a'.repeat(40);
  const report: Report = { schema: reportSchema, subject: { kind: 'commit', id: sha }, generatedAt: '2026-11-20T00:00:00.000Z',
    status: 'partial', scope: { files: 2, parsed: 1 },
    appliedConfig: { profile: 'private-config', source: { excludedPaths: ['private-path/**'], excludedDirectories: ['private-directory'] } },
    definitions: { [definitions.lines]: 'Physical lines', [definitions.coverage]: 'LCOV',
      [definitions.complexity]: 'Cyclomatic complexity', 'private/rule': 'private-rule' },
    diagnostics: [{ operation: 'test', state: 'failed', message: 'private-diagnostic' }], measurements: [
      { definition: definitions.lines, target: 'file', path: 'private-filename.ts', value: 11 },
      { definition: definitions.lines, target: 'file', path: 'examples/Dockerfile.dev.test', value: 4 },
      { definition: definitions.lines, target: 'file', path: 'readme.md', value: 7 },
      { definition: definitions.lines, target: 'file', path: 'deps/foo.qqx', value: 3 },
      { definition: definitions.complexity, target: 'function', path: 'private-filename.ts', name: 'private-function', line: 4, value: 3 },
      { definition: 'private/rule', target: 'file', path: 'private-filename.ts', value: 1 },
      { definition: definitions.coverage, target: 'repository', value: 0.5, covered: 2, total: 4 },
    ] };
  const store = new LocalReportStore(join(dir, '.repometry'));
  await store.save(report);
  await store.save({ ...report, subject: { kind: 'working-tree', id: 'b'.repeat(64) } });

  await writeFile(join(dir, '.repometry', 'components.json'), JSON.stringify([{ name: 'Old component', pathGlobs: ['private-*'] }]));
  const result = invoke(dir, ['report', 'html=viewer', '--source', 'none']);
  assert.equal(result.status, 0, result.stderr);
  const viewer = join(dir, 'viewer');
  const app = await readdir(new URL('.', import.meta.resolve('@repometry/report/internal/html/app/viewer.js')));
  const wire = await readdir(new URL('.', import.meta.resolve('@repometry/report/internal/json/wire/summary-model.js')));
  const resources = await readdir(new URL('.', import.meta.resolve('@repometry/report/internal/assets/index.html')));
  const scripts = [...app, ...wire].filter(name => name.endsWith('.js'));
  const assets = [...scripts, ...resources.filter(name => name.endsWith('.css') || name === 'index.html')];
  assert.deepEqual((await readdir(viewer)).sort(),
    [...assets, 'coverage.svg', 'details', 'export-files.json', 'legal.svg', 'maintainability.svg', 'repometry.svg', 'security.svg', 'summary.json'].sort());
  const html = await readFile(join(viewer, 'index.html'), 'utf8');
  assert.ok(html.includes(`name="repometry-project" content="${basename(dir)}"`));
  assert.match(html, /name="repometry-view" content="private"/);
  await expectShippedModules(viewer, html, scripts);
  const summaryText = await readFile(join(viewer, 'summary.json'), 'utf8');
  assert.doesNotMatch(summaryText, /private-/);
  const summary: unknown = decodeViewerSummary(JSON.parse(summaryText));
  const schemas = new Ajv2020({ schemas: [metricCatalog, summaryV1, compactV1, reportV2, fileMetricsV1] });
  const validSummary = schemas.compile<RepositorySummary>(summaryV1);
  assert.ok(validSummary(summary), JSON.stringify(validSummary.errors));
  assert.deepEqual(summary.commits.map(row => row.sha), [sha]);
  assert.ok(summary.commits[0]?.detail, 'the commit links its details');
  assert.equal(summary.commits[0].counts?.componentCount, 0, 'the former components file is ignored');
  assert.equal(summary.commits[0].generatedAt, report.generatedAt);
  assert.equal(summary.commits[0].maxComplexity, 3);
  assert.deepEqual(summary.commits[0].lineCoverage, { covered: 2, total: 4 });
  // A recorded source names the report in full and marks the name as the repo's; a title the user gives wins.
  const named = async (...options: string[]) => {
    assert.equal(invoke(dir, ['report', 'html=viewer', '--source', 'github:acme/tool', ...options]).status, 0);
    return /name="repometry-project" content="([^>]*)>/.exec(await readFile(join(viewer, 'index.html'), 'utf8'))?.[1];
  };
  assert.equal(await named(), 'acme/tool" data-repository');
  assert.equal(await named('--title', 'acme/Tool'), 'acme/Tool"');

  await writeFile(join(dir, 'repometry.config.json'), JSON.stringify({ components: [
    { name: ' Matching component ', include: ['private-*', 'private-*'], description: 'Source files' },
    { name: 'Empty component', include: ['other/*'] },
  ], branch: 'report-branch' }));
  const detailed = invoke(dir, ['report', 'html=private-viewer', '--source', 'none', '--title', 'Demo <"name">']);
  assert.equal(detailed.status, 0, detailed.stderr);
  const page = await readFile(join(dir, 'private-viewer', 'index.html'), 'utf8');
  assert.match(page, /name="repometry-view" content="private"/);
  assert.match(page, /name="repometry-project" content="Demo &lt;&quot;name&quot;&gt;"/);
  const initialSummary = decodeViewerSummary(JSON.parse(await readFile(join(dir, 'private-viewer', 'summary.json'), 'utf8'))) as RepositorySummary;
  assert.equal(initialSummary.commits.length, 1);
  assert.deepEqual(initialSummary.source, { branch: 'report-branch' });
  assert.deepEqual(initialSummary.commits[0]!.counts, { findingCount: 0, diagnosticCount: 1, componentCount: 2, hasCoverage: true });
  const firstPath = initialSummary.commits[0]!.detail as string;
  assert.match(firstPath, new RegExp(`^details/${sha}-[a-f0-9]{64}\\.json$`));
  const rawFirstDetail = await readFile(join(dir, 'private-viewer', firstPath), 'utf8');
  const validInspection = schemas.compile(inspectionV1);
  assert.ok(validSummary(initialSummary), JSON.stringify(validSummary.errors));
  const validWire = schemas.compile(inspectionV7);
  assert.ok(validWire(JSON.parse(rawFirstDetail)), JSON.stringify(validWire.errors));
  const detail = await inspectionDecoder(name => readFile(join(dir, 'private-viewer', name), 'utf8'),
    name => readFile(join(dir, 'private-viewer', name)))(firstPath);
  assert.ok(validInspection(detail), JSON.stringify(validInspection.errors));
  assert.deepEqual(detail.context?.exclusions?.paths, ['private-path/**']);
  const { files, languages } = detail.inspection.metrics;
  const display = (path: string) => languages?.[files.find(file => file.path === path)!.language!];
  assert.deepEqual(display('private-filename.ts'), { id: 'typescript', label: 'TypeScript', color: '#3178c6', analysed: true, syntax: jsSyntax });
  assert.deepEqual(display('examples/Dockerfile.dev.test'),
    { id: 'dockerfile', label: 'Dockerfile', color: '#4f9a94', analysed: true, syntax: dockerfileSyntax });
  assert.deepEqual(display('readme.md'), { id: 'markdown', label: 'Markdown', color: '#768390', analysed: true });
  assert.deepEqual(display('deps/foo.qqx'), { id: 'qqx', label: 'QQX', analysed: true });
  assert.ok(files.every(file => file.analysed === undefined));
  assert.deepEqual(await store.read(report.subject), report);
  assert.deepEqual(detail.inspection.components?.map(entry => [entry.component.name, entry.paths]),
    [['Matching component', ['private-filename.ts']], ['Empty component', []]]);
  assert.equal(detail.inspection.diagnostics[0]?.message, 'private-diagnostic');
  await store.save({ ...report, generatedAt: '2026-11-21T00:00:00.000Z', diagnostics: [] });
  const refreshed = invoke(dir, ['report', 'html=private-viewer', '--source', 'none', '--branch', 'explicit-branch']);
  assert.equal(refreshed.status, 0, refreshed.stderr);
  const nextSummary = decodeViewerSummary(JSON.parse(await readFile(join(dir, 'private-viewer', 'summary.json'), 'utf8'))) as RepositorySummary;
  assert.notEqual(nextSummary.commits[0]!.detail, firstPath);
  assert.equal(nextSummary.commits[0]!.counts?.diagnosticCount, 0);
  assert.deepEqual(nextSummary.source, { branch: 'explicit-branch' });
  assert.equal(await readFile(join(dir, 'private-viewer', firstPath), 'utf8'), rawFirstDetail);
  assert.equal(invoke(dir, ['report', 'html=private-viewer']).status, 0);
  const projectIndex = invoke(tmpdir(), ['projects', dir]);
  assert.equal(projectIndex.status, 0, projectIndex.stderr);
  const projects = await readFile(join(dir, 'projects.json'), 'utf8');
  assert.deepEqual(JSON.parse(projects).projects.map((entry: { name: string }) => entry.name), ['private-viewer', 'viewer']);
  assert.doesNotMatch(projects, /private-(?:filename|directory|config|diagnostic)/);

  await mkdir(join(dir, 'existing'));
  await writeFile(join(dir, 'existing', 'index.html'), 'keep me');
  const conflict = invoke(dir, ['report', 'html=existing']);
  assert.equal(conflict.status, 1);
  assert.equal(await readFile(join(dir, 'existing', 'index.html'), 'utf8'), 'keep me');
});

test('re-export removes only listed obsolete modules and upgrades legacy destinations', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'repometry-re-export-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new LocalReportStore(join(dir, '.repometry'));
  await store.save({ schema: reportSchema, subject: { kind: 'commit', id: 'a'.repeat(40) },
    generatedAt: '2026-11-20T00:00:00.000Z', status: 'complete', appliedConfig: { profile: 'fixture' }, definitions: {},
    scope: { files: 0, parsed: 0 }, measurements: [], diagnostics: [] });

  const viewer = join(dir, 'viewer');
  const manifestPath = join(viewer, 'export-files.json');
  const readManifest = async () => JSON.parse(await readFile(manifestPath, 'utf8')) as { schema: string; files: string[] };
  const obsoleteName = 'viewer-retired-export-test.js';
  const obsolete = join(viewer, obsoleteName);
  const exportViewer = () => invoke(dir, ['report', 'html=viewer']);
  const first = exportViewer();
  assert.equal(first.status, 0, first.stderr);
  const manifest = await readManifest();
  assert.equal(manifest.schema, 'urn:repometry:schema:viewer-export-files:1');
  assert.ok(manifest.files.includes('export-files.json') && manifest.files.includes('summary.json'));
  assert.ok(manifest.files.some(name => name.startsWith('details/')));
  await writeFile(obsolete, 'old module');
  const unlisted = exportViewer();
  assert.equal(unlisted.status, 1, unlisted.stderr);
  assert.equal(await readFile(obsolete, 'utf8'), 'old module');

  const recorded = { ...manifest, files: [...manifest.files, obsoleteName] };
  await writeFile(manifestPath, JSON.stringify(recorded));
  const upgraded = exportViewer();
  assert.equal(upgraded.status, 0, upgraded.stderr);
  await assert.rejects(readFile(obsolete), { code: 'ENOENT' });
  assert.deepEqual(await readManifest(), manifest);

  await rm(manifestPath);
  await writeFile(obsolete, 'legacy module');
  const legacy = exportViewer();
  assert.equal(legacy.status, 0, legacy.stderr);
  await assert.rejects(readFile(obsolete), { code: 'ENOENT' });
  assert.deepEqual(await readManifest(), manifest);

  const outside = join(dir, 'outside.js');
  await writeFile(outside, 'keep outside');
  await writeFile(manifestPath, JSON.stringify({ ...manifest, files: [...manifest.files, '../outside.js'] }));
  assert.match(exportViewer().stderr, /Invalid viewer export file list/);
  assert.equal(await readFile(outside, 'utf8'), 'keep outside');

  await rm(manifestPath);
  await writeFile(obsolete, 'keep without valid summary');
  await writeFile(join(viewer, 'summary.json'), '{}');
  assert.equal(exportViewer().status, 1);
  assert.equal(await readFile(obsolete, 'utf8'), 'keep without valid summary');
});

async function expectShippedModules(directory: string, html: string, scripts: readonly string[]): Promise<void> {
  const shipped = new Map(await Promise.all(scripts.map(async name => [name, await readFile(join(directory, name), 'utf8')] as const)));
  const entryPoints = [...html.matchAll(/<script[^>]+type="module"[^>]+src="([^"]+)"/g)];
  assert.ok(entryPoints.length > 0, 'The report HTML has a module entry point');
  function check(source: string, reference: string): void {
    const [path, query] = reference.split('?', 2);
    const content = path === undefined ? undefined : shipped.get(posix.join(posix.dirname(source), path));
    assert.ok(reference.startsWith('.') && content !== undefined, `${source} must resolve its module ${reference} inside the export`);
    assert.equal(query, 'v=' + createHash('sha256').update(content).digest('hex'), reference);
  }
  for (const entry of entryPoints) check('index.html', entry[1]!);
  for (const [name, code] of shipped) {
    assert.doesNotMatch(code, /^\/\/# sourceMappingURL=/m, name);
    const ast = parse(code, { sourceType: 'module', createImportExpressions: true });
    traverseFast(ast, node => {
      if (node.type === 'ImportDeclaration' || node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') {
        if (node.source) check(name, node.source.value);
      } else if (node.type === 'ImportExpression' && node.source.type === 'StringLiteral') {
        check(name, node.source.value);
      }
    });
  }
}

function invoke(cwd: string, args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' });
}

test('the command registry handles scoped help, suggestions, version and plugin discovery', () => {
  const directory = process.cwd();
  const help = invoke(directory, ['help', 'report']);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /^Usage: repometry report \[html\|json\|codequality\[=PATH\]\]\.\.\./);
  const overview = invoke(directory, ['help']);
  assert.equal(overview.stdout.match(/Usage:/g)?.length, 1);
  assert.match(overview.stdout, /^ {7}repometry TARGET /m);
  assert.match(help.stdout, /--source/);
  const unknown = invoke(directory, ['report', '--soruces', 'example']);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /Did you mean --source/);
  assert.match(invoke(directory, ['--version']).stdout.trim(), /^\d+\.\d+\.\d+ repometry$/);
  const listing = JSON.parse(invoke(directory, ['-C', directory, 'plugins']).stdout);
  assert.ok(listing.importers.includes('sarif-secrets'));
  assert.ok(listing.importers.includes('cobertura'));
  assert.ok(listing.plugins.some((plugin: { id: string; category: string }) => plugin.id === 'github' && plugin.category === 'source'));
});

test('report validates separate destinations and the default output is under the store workspace', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'repometry-report-default-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const invalid = invoke(dir, ['report', 'html=out', 'json=out']);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /separate output/);
  const result = invoke(dir, ['report']);
  assert.equal(result.status, 0, result.stderr);
  assert.ok((await readFile(join(dir, '.repometry', 'report', 'html', 'index.html'), 'utf8')).includes('repometry-view'));
});

test('repository and store options are scoped to the commands that use them', () => {
  const directory = process.cwd();
  for (const [commands, option, value] of [
    [['view', 'projects', 'cache'], '--repo', directory],
    [['review', 'plugins', 'projects', 'cache'], '--store', '.repometry'],
  ] as const) {
    for (const command of commands) {
      const help = invoke(directory, ['help', command]);
      assert.equal(help.status, 0, help.stderr);
      assert.ok(!help.stdout.includes(option), help.stdout);
      const unknown = invoke(directory, [option, value, command]);
      assert.equal(unknown.status, 1);
      assert.match(unknown.stderr, new RegExp(option + ' is not an option of ' + command));
    }
  }
  assert.match(invoke(directory, ['help', 'analyze']).stdout, /-C, --repo DIR/);
  assert.match(invoke(directory, ['help', 'view']).stdout, /--store PATH/);
});

test('working-tree discovery counts only unconfigured official languages in scope', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'repometry-language-discovery-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'vendor'));
  await writeFile(join(dir, 'a.rb'), 'def first; 1; end\n');
  await writeFile(join(dir, 'b.rb'), 'def second; 2; end\n');
  await writeFile(join(dir, 'vendor', 'excluded.rb'), 'def dependency; 3; end\n');
  await writeFile(join(dir, 'script.sh'), 'true\n');
  await writeFile(join(dir, 'index.js'), 'const value = 1;\n');
  const scan = invoke(dir, ['analyze', '--working-tree', '--exclude', 'vendor']);
  assert.equal(scan.status, 0, scan.stderr);
  assert.match(scan.stderr, /^Ruby: 2 files have no configured parser\./m);
  assert.match(scan.stderr, /^Bash: 1 file has no configured parser\./m);
  assert.equal(scan.stderr.trim().split('\n').length, 2);
  assert.match(scan.stderr, /npm install -D @repometry\/language-ruby/);
  assert.deepEqual(JSON.parse(scan.stdout).scope, { files: 1, parsed: 1 });

  await writeFile(join(dir, 'repometry.config.json'), JSON.stringify({ plugins: ['@repometry/language-ruby'], exclude: ['vendor'] }));
  const configured = invoke(dir, ['analyze', '--working-tree']);
  assert.equal(configured.status, 0, configured.stderr);
  assert.match(configured.stderr, /^Bash: 1 file has no configured parser\./);
  assert.equal(configured.stderr.trim().split('\n').length, 1);
  assert.deepEqual(JSON.parse(configured.stdout).scope, { files: 3, parsed: 3 });

  await writeFile(join(dir, 'repometry.config.json'), JSON.stringify({
    plugins: ['@repometry/language-ruby', '@repometry/language-bash'], exclude: ['vendor'],
  }));
  const both = invoke(dir, ['analyze', '--working-tree']);
  assert.equal(both.status, 0, both.stderr);
  assert.equal(both.stderr, '');
  assert.deepEqual(JSON.parse(both.stdout).scope, { files: 4, parsed: 4 });
});

test('the CLI alone lists JavaScript and TypeScript files unparsed and names the package that parses them', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'repometry-cli-alone-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await Promise.all([writeFile(join(dir, 'index.js'), 'export const x = 1;\n'), writeFile(join(dir, 'util.ts'), 'export const y = 2;\n')]);
  const slim = fileURLToPath(new URL('helpers/slim-cli.js', import.meta.url));
  const run = (args: string[]) => spawnSync(process.execPath, [slim, ...args], { cwd: dir, encoding: 'utf8' });
  const scan = run(['analyze', '--working-tree']);
  assert.equal(scan.status, 0, scan.stderr);
  assert.deepEqual(scan.stderr.trim().split('\n'), ['JavaScript', 'TypeScript'].map(label =>
    `${label}: 1 file has no configured parser. Install @repometry/language-javascript next to Repometry ` +
    '(npm install -D @repometry/language-javascript) and add it to plugins in repometry.config.json.'));
  const result = JSON.parse(scan.stdout) as { subject: { id: string }; scope: unknown; diagnostics: number };
  assert.deepEqual([result.scope, result.diagnostics], [{ files: 0, parsed: 0 }, 0]);
  const shown = run(['show', result.subject.id, '--files']);
  assert.equal(shown.status, 0, shown.stderr);
  assert.deepEqual((JSON.parse(shown.stdout) as { files: { path: string; analysed: boolean }[] }).files
    .map(({ path, analysed }) => [path, analysed]), [['index.js', false], ['util.ts', false]]);
});

test('working-tree discovery marks only experimental parser hints', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'repometry-experimental-hints-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await Promise.all([
    writeFile(join(dir, 'example.sh'), 'printf hello\n'),
    writeFile(join(dir, 'example.fish'), 'echo hello\n'),
    writeFile(join(dir, 'example.c'), 'int x = 1;\n'),
    writeFile(join(dir, 'example.cpp'), 'constexpr int x = 1;\n'),
    writeFile(join(dir, 'Example.cs'), 'class Example {}\n'),
    writeFile(join(dir, 'Example.swift'), 'let x = 1\n'),
    writeFile(join(dir, 'example.F90'), 'program example\nend program\n'),
    writeFile(join(dir, 'Example.pas'), 'program Example; begin end.\n'),
    writeFile(join(dir, 'Example.sol'), 'contract Example {}\n'),
    writeFile(join(dir, 'Example.dpk'), 'package Example; end.\n'),
    writeFile(join(dir, 'example.erl'), '-module(example).\n'),
    writeFile(join(dir, 'Example.hs'), 'module Example where\n'),
    writeFile(join(dir, 'Example.m'), '@interface Example\n@end\n'),
    writeFile(join(dir, 'example.ps1'), 'Write-Output 1\n'),
    writeFile(join(dir, 'build.gradle'), 'def count() { 1 }\n'),
    writeFile(join(dir, 'Example.fs'), 'module Example\n'),
    writeFile(join(dir, 'example.jl'), 'count() = 1\n'),
    writeFile(join(dir, 'example.clj'), '(defn count [] 1)\n'),
    writeFile(join(dir, 'project.edn'), '{:deps {}}\n'),
    writeFile(join(dir, 'Jenkinsfile'), 'pipeline {}\n'),
    writeFile(join(dir, 'index.js'), 'const x = 1;\n'),
  ]);
  const scan = invoke(dir, ['analyze', '--working-tree']);
  assert.equal(scan.status, 0, scan.stderr);
  assert.deepEqual(scan.stderr.trim().split('\n'), [
    ['Bash', '@repometry/language-bash', ''],
    ['C', '@repometry/language-c', ' (experimental)'],
    ['Clojure', '@repometry/language-clojure', ''],
    ['C++', '@repometry/language-cpp', ' (experimental)'],
    ['C#', '@repometry/language-csharp', ''],
    ['Erlang', '@repometry/language-erlang', ' (experimental)'],
    ['Fortran', '@repometry/language-fortran', ' (experimental)'],
    ['F#', '@repometry/language-fsharp', ' (experimental)'],
    ['Groovy', '@repometry/language-groovy', ' (experimental)'],
    ['Haskell', '@repometry/language-haskell', ''],
    ['Julia', '@repometry/language-julia', ' (experimental)'],
    ['Objective-C', '@repometry/language-objc', ' (experimental)'],
    ['Delphi/Pascal', '@repometry/language-pascal', ' (experimental)'],
    ['PowerShell', '@repometry/language-powershell', ' (experimental)'],
    ['Solidity', '@repometry/language-solidity', ''],
    ['Swift', '@repometry/language-swift', ''],
  ].map(([label, name, status]) => `${label}: 1 file has no configured parser. Install ${name}${status} next to Repometry ` +
    `(npm install -D ${name}) and add it to plugins in repometry.config.json.`));
  assert.deepEqual(JSON.parse(scan.stdout).scope, { files: 1, parsed: 1 });
});
