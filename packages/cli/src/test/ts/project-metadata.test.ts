import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Ajv2020 } from 'ajv/dist/2020.js';
import inspectionSchema from '@repometry/report/internal/schemas/viewer-inspection-v1.schema.json' with { type: 'json' };
import inspectionDeltaSchema from '@repometry/report/internal/schemas/viewer-inspection-v5.schema.json' with { type: 'json' };
import fileMetricsSchema from '@repometry/report/internal/schemas/file-metrics-v1.schema.json' with { type: 'json' };
import metricCatalogSchema from '@repometry/report/internal/schemas/metric-catalog-v1.schema.json' with { type: 'json' };
import reportSchema from '@repometry/report/internal/schemas/report-v2.schema.json' with { type: 'json' };
import { isProjectMetadata, projectMetadata } from '@repometry/core/internal/model/project-metadata.js';
import { inspect } from '../../main/ts/compose/inspect.js';
import { readProjectManifest } from '@repometry/inspections/internal/legal/project-manifest.js';
import { commitSummary } from '@repometry/report/internal/json/projections/commit-summary.js';
import { inspectionAsset } from '@repometry/report/internal/json/projections/inspection-details.js';
import { LocalReportStore } from '@repometry/report/internal/json/store/local-store.js';
import { readReport } from '@repometry/report/internal/json/validation/report.js';
import { unpackJson } from '@repometry/report/internal/json/wire/compact-json.js';
import { inspectionDecoder } from '@repometry/report/internal/json/wire/inspection-delta.js';
import { localInspectionFile } from './helpers/legacy-inspection-files.js';

const source = (path: string, text: string) => ({ path, bytes: Buffer.from(text) });

test('project metadata reads supported root manifest formats without loading project code', async () => {
  const fixtures = [
    ['package.json', '{"description":" npm ","keywords":[" tools ","tools",""],"homepage":"https://example.com/npm"}',
      { description: 'npm', keywords: ['tools'], homepage: 'https://example.com/npm' }],
    ['composer.json', '{"description":"Composer","keywords":["php"],"homepage":"https://example.com/php"}',
      { description: 'Composer', keywords: ['php'], homepage: 'https://example.com/php' }],
    ['pyproject.toml', '[project]\ndescription = "Python"\nkeywords = ["tools"]\n[project.urls]\nHomePage = "https://example.com/py"\n',
      { description: 'Python', keywords: ['tools'], homepage: 'https://example.com/py' }],
    ['Cargo.toml', '[package]\ndescription = """\nA Rust crate\nwith a multiline description"""\nkeywords = [\n"rust",\n]\nhomepage = "https://example.com/rs"\n',
      { description: 'A Rust crate\nwith a multiline description', keywords: ['rust'], homepage: 'https://example.com/rs' }],
    ['example.gemspec', "Gem::Specification.new do |s|\n  s.summary = 'Ruby'\n  s.description = File.read('README')\n  s.homepage = 'https://example.com/rb' # literal\nend\n",
      { description: 'Ruby', homepage: 'https://example.com/rb' }],
    ['pom.xml', '<project xmlns="http://maven.apache.org/POM/4.0.0"><description>Java &amp; XML</description><scm><url>https://example.com/scm</url></scm><url><![CDATA[https://example.com/jvm?q=1&k=2]]></url></project>',
      { description: 'Java & XML', homepage: 'https://example.com/jvm?q=1&k=2' }],
  ] as const;
  for (const [manifest, text, fields] of fixtures) {
    assert.deepEqual(await readProjectManifest([source(manifest, text)]), { manifest, ...fields }, manifest);
  }
});

test('project metadata uses one valid root manifest and bounds what it keeps', async () => {
  assert.deepEqual(await readProjectManifest([
    source('packages/app/package.json', '{"description":"nested"}'),
    source('package.json', '{"homepage":"https://user:pass@example.com/"}'),
    source('composer.json', '{malformed'),
    source('z.gemspec', 'g.description = "z"'),
    source('a.gemspec', 'g.description = "a"'),
    source('pom.xml', '<project><description>pom</description></project>'),
  ]), { manifest: 'a.gemspec', description: 'a' });
  assert.equal(await readProjectManifest([
    source('package.json', '{"homepage":"http://example.com/"}'),
    source('example.gemspec', 'g.description = "#{File.read(\'README\')}"'),
    source('pom.xml', '<project><description>unclosed'),
  ]), undefined);

  const keywords = Array.from({ length: 25 }, (_, index) => String(index).padEnd(60, 'a'));
  const metadata = await readProjectManifest([source('package.json',
    JSON.stringify({ description: 'a'.repeat(1023) + ' more', keywords }))]);
  assert.equal(metadata?.description, 'a'.repeat(1023));
  assert.equal(metadata?.keywords?.length, 20);
  assert.equal(metadata?.keywords?.at(-1)?.length, 50);
});

test('a homepage is kept only as a normalized HTTPS address without credentials', () => {
  const homepage = (value: unknown) => projectMetadata('package.json', { description: 'Tool', homepage: value })?.homepage;
  assert.equal(homepage('  HTTPS://Example.com/a b  '), 'https://example.com/a%20b');
  for (const rejected of ['https://', 'https://exa mple.com', 'https://[::1', 'http://example.com', 'ftp://example.com', 'example.com',
    'https://user@example.com', 'https://user:secret@example.com', 5, undefined]) assert.equal(homepage(rejected), undefined, String(rejected));
  assert.equal(projectMetadata('package.json', { homepage: 'https://' }), undefined);
});

test('stored project metadata must already be in the form the reader writes', () => {
  const valid = { manifest: 'package.json', description: 'Tool', keywords: ['a', 'b'], homepage: 'https://example.com/' };
  assert.equal(isProjectMetadata(valid), true);
  assert.equal(isProjectMetadata({ manifest: 'x.gemspec', homepage: 'https://example.com/' }), true);
  const invalid: unknown[] = [null, 'text', {}, { manifest: 'package.json' }, { ...valid, manifest: 'src/package.json' }, { ...valid, manifest: 'Makefile' },
    { ...valid, description: ' padded ' }, { ...valid, description: '' }, { ...valid, description: 'x'.repeat(1025) },
    { ...valid, keywords: [] }, { ...valid, keywords: 'a' }, { ...valid, keywords: ['a', 'a'] }, { ...valid, keywords: ['a', 5] }, { ...valid, keywords: [' a'] },
    { ...valid, keywords: ['k'.repeat(51)] }, { ...valid, keywords: Array.from({ length: 21 }, (_, index) => 'k' + index) },
    { ...valid, homepage: 'https://example.com' }, { ...valid, homepage: 'http://example.com/' }, { ...valid, homepage: 5 }];
  for (const value of invalid) assert.equal(isProjectMetadata(value), false, JSON.stringify(value));
  assert.equal(isProjectMetadata({ manifest: 'package.json', keywords: ['k'.repeat(50)] }), true);
  assert.equal(isProjectMetadata({ manifest: 'package.json', keywords: Array.from({ length: 20 }, (_, index) => 'k' + index) }), true);
});

test('working-tree metadata is part of the snapshot and survives the report and inspection formats', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'repometry-project-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const directory = join(temp, 'source');
  const output = join(temp, 'data');
  await mkdir(directory);
  const manifest = join(directory, 'pom.xml');
  await writeFile(manifest, '<project><description>Project A</description></project>');
  const request = { directory, output, source: { workingTree: true } } as const;
  const first = await inspect(request);
  assert.deepEqual(first.project, { manifest: 'pom.xml', description: 'Project A' });
  const store = new LocalReportStore(output);
  assert.deepEqual((await store.read(first.subject)).project, first.project);
  assert.throws(() => readReport({ ...first, project: { manifest: 'pom.xml', homepage: 'https://user:password@example.com/' } }),
    /invalid project metadata/);
  const detailText = localInspectionFile(inspectionAsset(first));
  const readDetail = inspectionDecoder(async () => detailText);
  assert.deepEqual((await readDetail('inspection/' + first.subject.id + '-' + '0'.repeat(64) + '.json')).inspection.project, first.project);
  assert.equal('project' in commitSummary(first), false);

  await writeFile(manifest, '<project><description>Project B</description></project>');
  const second = await inspect(request);
  assert.notEqual(first.subject.id, second.subject.id);
  assert.deepEqual(second.project, { manifest: 'pom.xml', description: 'Project B' });
  assert.equal((await inspect({ ...request, exclude: ['pom.xml'] })).project, undefined);
});

test('viewer details recover the root license from saved Legal evidence without a project manifest', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'repometry-project-license-metadata-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const directory = join(temp, 'source');
  const output = join(temp, 'data');
  await mkdir(directory);
  await writeFile(join(directory, 'LICENSE'), await readFile('../../LICENSE'));
  const report = await inspect({ directory, output, source: { workingTree: true } });
  const stored = await new LocalReportStore(output).read(report.subject);
  assert.equal(stored.project, undefined);
  const detail = inspectionAsset(stored);
  assert.deepEqual(detail.inspection.project, { license: 'MIT', licenseFile: 'LICENSE' });
  assert.equal('project' in commitSummary(stored), false);
  const schemas = new Ajv2020({ schemas: [fileMetricsSchema, metricCatalogSchema, reportSchema, inspectionSchema] });
  const validate = schemas.compile(inspectionSchema);
  assert.ok(validate(detail), JSON.stringify(validate.errors));
  const validateWire = schemas.compile(inspectionDeltaSchema);
  assert.ok(validateWire(unpackJson(JSON.parse(localInspectionFile(detail)))), JSON.stringify(validateWire.errors));

  await writeFile(join(directory, 'LICENSE'), 'No recognised license text.');
  const unknown = await inspect({ directory, output, source: { workingTree: true } });
  assert.deepEqual(inspectionAsset(unknown).inspection.project, { licenseFile: 'LICENSE' });

  await rm(join(directory, 'LICENSE'));
  await mkdir(join(directory, 'legal'));
  await writeFile(join(directory, 'legal', 'terms.md'), await readFile('../../LICENSE'));
  await writeFile(join(directory, 'package.json'), JSON.stringify({
    name: 'sample-project', description: 'Root metadata', license: 'SEE LICENSE IN legal/terms.md',
  }));
  const referenced = await inspect({ directory, output, source: { workingTree: true } });
  assert.deepEqual(inspectionAsset(referenced).inspection.project, {
    manifest: 'package.json', description: 'Root metadata', license: 'MIT', licenseFile: 'legal/terms.md',
  });
});
