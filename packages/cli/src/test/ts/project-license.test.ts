import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { checkedProjectLicense } from '@repometry/core/internal/model/project-license.js';
import { legalSummary } from '@repometry/core/internal/model/quality-summary.js';
import type { Report } from '@repometry/core/internal/model/report.js';
import { workingSnapshot } from '@repometry/core/internal/model/snapshot.js';
import { inspect } from '../../main/ts/compose/inspect.js';

async function workspace(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-project-license-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return {
    inspect: (exclude?: readonly string[]) => inspect({ directory, output: join(directory, '.repometry', 'data'), source: { workingTree: true }, exclude }),
    async write(path: string, contents: string) {
      const file = join(directory, path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, contents);
    },
  };
}

function findings(report: Report) {
  return (report.findings ?? []).filter(finding => finding.rule === 'project-license');
}

async function mit() {
  const text = await readFile(resolve('../../LICENSE'), 'utf8');
  return text.replace(/^Copyright.*$/m, 'Copyright (c) 1989 Example Maintainers');
}

test('a root license activates Legal, normalizes a copyright holder and matches static declarations', async t => {
  const fixture = await workspace(t);
  await fixture.write('LICENSE.md', (await mit()).replaceAll('\n', '\r\n'));
  await fixture.write('package.json', JSON.stringify({ name: 'demo', license: 'mit', workspaces: ['packages/reference'] }));
  await fixture.write('composer.json', '{"repositories":[{"type":"path","url":"./packages/lib"}]}');
  await fixture.write('Cargo.toml', '[workspace]\nmembers = ["packages/tool", "packages/reference"]\n');
  await fixture.write('pyproject.toml', '[tool.uv.workspace]\nmembers = ["packages/app", "packages/reference"]\n');
  await fixture.write('packages/lib/composer.json', JSON.stringify({ license: ['MIT', 'Apache-2.0'] }));
  await fixture.write('packages/tool/Cargo.toml', '[package]\nlicense = "MIT" # SPDX\n[metadata]\nlicense = "CC0-1.0"\n');
  await fixture.write('packages/app/pyproject.toml', '[project]\nlicense = { text = "MIT" }\n');
  await fixture.write('packages/reference/package.json', JSON.stringify({ license: 'SEE LICENSE IN ../../LICENSE.md' }));
  await fixture.write('packages/reference/Cargo.toml', '[package]\nlicense-file = "../../LICENSE.md"\n');
  await fixture.write('packages/reference/pyproject.toml', '[project]\nlicense = { file = "../../LICENSE.md" }\n');
  await fixture.write('license-matcher.ts', 'export const title = "License";\n');
  await fixture.write('packages/example/example.gemspec', "Gem::Specification.new do |spec|\n  spec.licenses = ['MIT', 'Apache-2.0']\nend\n");
  const report = await fixture.inspect();
  assert.deepEqual(findings(report), []);
  assert.equal(report.status, 'complete');
  assert.equal(report.measurements.find(row => row.definition === checkedProjectLicense)?.path, 'LICENSE.md');
  assert.deepEqual(legalSummary(report), { checked: 0, inputs: 0, grade: 'A', low: 0, medium: 0, high: 0, unknown: 0 });
});

test('a declared license with no root document reports a medium finding', async t => {
  const fixture = await workspace(t);
  await fixture.write('package.json', JSON.stringify({ name: 'demo', license: 'MIT' }));
  const report = await fixture.inspect();
  assert.deepEqual(findings(report).map(({ path, anchor, level }) => [path, anchor, level]), [['package.json', 'missing-root', 'medium']]);
  assert.equal(legalSummary(report)?.grade, 'C');
});

test('a package license wins over the root while siblings inherit the root', async t => {
  const fixture = await workspace(t);
  await fixture.write('COPYING', await mit());
  await fixture.write('Cargo.toml', '[workspace]\nmembers = ["packages/other"]\n');
  await fixture.write('pyproject.toml', '[tool.uv.workspace]\nmembers = ["packages/local"]\n');
  await fixture.write('packages/local/LICENCE', 'Local policy text that does not match an SPDX license.\n');
  await fixture.write('packages/local/pyproject.toml', '[project]\nlicense = "Apache-2.0"\n');
  await fixture.write('packages/other/Cargo.toml', '[package]\nlicense = "Apache-2.0"\n');
  await fixture.write('unrelated.gemspec', "spec.license = 'MIT'\n");
  const report = await fixture.inspect();
  assert.deepEqual(findings(report).map(({ path, anchor, level }) => [path, anchor, level]), [
    ['packages/other/Cargo.toml', 'manifest-disagrees', 'medium'],
  ]);
});

test('a package can document each license under its own directory', async t => {
  const fixture = await workspace(t);
  const apache = await readFile(resolve('../language-elixir/src/main/resources/tree-sitter.LICENSE'), 'utf8');
  const manifest = JSON.stringify({ name: 'demo', license: 'MIT AND Apache-2.0' });
  await fixture.write('LICENSE', await mit());
  await fixture.write('package.json', '{"private":true,"workspaces":["packages/*"]}');
  await fixture.write('packages/parser/package.json', manifest);
  await fixture.write('packages/parser/src/main/resources/tree-sitter.LICENSE', apache);
  await fixture.write('packages/undocumented/package.json', manifest);
  const report = await fixture.inspect();
  assert.deepEqual(findings(report).map(({ path, anchor, level }) => [path, anchor, level]), [
    ['packages/undocumented/package.json', 'manifest-disagrees', 'medium'],
  ]);
});

test('a bundled license by itself leaves the project license check inactive', async t => {
  const fixture = await workspace(t);
  await fixture.write('resources/grammar.LICENSE', await mit());
  const report = await fixture.inspect();
  assert.deepEqual(findings(report), []);
  assert.ok(!report.measurements.some(row => row.definition === checkedProjectLicense));
});

test('an unidentified license remains evidence without a finding', async t => {
  const fixture = await workspace(t);
  const license = await mit();
  await fixture.write('LICENSE', license);
  await fixture.write('package.json', '{"license":"Apache-2.0"}');
  await fixture.write('LICENSE', license + '\nRedistribution requires a separate written agreement.\n');
  const next = await fixture.inspect();
  assert.deepEqual(findings(next), []);
  assert.equal(legalSummary(next)?.grade, 'A');
  const product = next.pluginData?.products['repometry.project-license-result/v1']?.[0]?.value;
  assert.deepEqual((product as { evidence?: unknown })?.evidence, [{ path: 'LICENSE', kind: 'unknown' }]);
});

test('manifests without declarations leave the project check inactive', async t => {
  const fixture = await workspace(t);
  await fixture.write('run.js', 'export const answer = 42;\n');
  const original = await fixture.inspect();
  await fixture.write('pyproject.toml', '[project]\ndescription = """\nlicense = "MIT"\n"""\n');
  await fixture.write('Cargo.toml', '[dependencies]\nlicense = "1.2"\n');
  const next = await fixture.inspect();
  assert.deepEqual(next.scope, original.scope);
  assert.deepEqual(findings(next), []);
  assert.equal(legalSummary(next), undefined);
  assert.ok(!next.measurements.some(row => row.definition === checkedProjectLicense));
  assert.ok(!next.pluginData?.rules.some(plugin => plugin.plugin === 'licenses'));
});


test('private and unlicensed manifests and vendor, fixture and example manifests do not activate Legal', async t => {
  const fixture = await workspace(t);
  await fixture.write('package.json', '{"private":true,"license":"Apache-2.0"}');
  await fixture.write('packages/closed/package.json', '{"name":"closed","license":"UNLICENSED"}');
  const skipped = ['vendor', 'third_party', 'third-party', 'external', 'deps', 'test', 'tests', '__tests__',
    'fixtures', '__fixtures__', 'testdata', 'example', 'examples'];
  for (const directory of skipped) {
    await fixture.write(`packages/${directory}/pkg/package.json`, '{"license":"Apache-2.0"}');
    await fixture.write(`packages/${directory}/pkg/LICENSE`, 'A fixture with unrelated license text.');
  }
  const report = await fixture.inspect();
  assert.deepEqual(findings(report), []);
  assert.equal(legalSummary(report), undefined);
});

test('only plain SPDX declarations are compared, including TOML after nested arrays', async t => {
  const fixture = await workspace(t);
  await fixture.write('LICENSE', await mit());
  await fixture.write('Cargo.toml', '[workspace]\nmembers = [\n  "project", # source crate\n  "other",\n]\n');
  await fixture.write('project/Cargo.toml',
    '[package]\nmetadata = [\n  ["values"]\n]\nlicense = "Apache-2.0"\n');
  await fixture.write('other/Cargo.toml', '[package]\nlicense.workspace = true\nlicense-files = ["LICENSE"]\n');
  await fixture.write('text/pyproject.toml', '[project]\nlicense = { text = "Apache-2.0" }\n');
  await fixture.write('file/pyproject.toml', '[project]\nlicense = { file = "bad" }\n');
  await fixture.write('invalid/demo.gemspec', 'spec.license = "not an SPDX expression"\n');
  await fixture.write('list/demo.gemspec', 'spec.licenses = ["Apache-2.0"]\n');
  const report = await fixture.inspect();
  assert.deepEqual(findings(report).map(({ path, anchor }) => [path, anchor]), [['project/Cargo.toml', 'manifest-disagrees']]);
});

test('a private workspace root needs no license when each published member supplies its own', async t => {
  const fixture = await workspace(t);
  const apache = await readFile(resolve('../language-elixir/src/main/resources/tree-sitter.LICENSE'), 'utf8');
  await fixture.write('package.json', '{"private":true,"license":"ISC","workspaces":{"packages":["modules/*"]}}');
  await fixture.write('modules/lone/package.json', '{"license":"MIT"}');
  await fixture.write('modules/lone/LICENSE', await mit());
  await fixture.write('modules/second/package.json', '{"license":"Apache-2.0"}');
  await fixture.write('modules/second/COPYING', apache);
  await fixture.write('modules/private/package.json', '{"private":true,"license":"GPL-3.0-only"}');
  assert.deepEqual(findings(await fixture.inspect()), []);

  await fixture.write('modules/missing/package.json', '{"license":"MIT"}');
  assert.deepEqual(findings(await fixture.inspect()).map(({ path, anchor }) => [path, anchor]),
    [['modules/missing/package.json', 'missing-root']]);
});

test('conventional license names supply project evidence', async t => {
  for (const path of ['UNLICENSE', 'LICENSES/MIT.txt', 'LICENSES', 'LICENSE.MIT', 'LICENSE-MIT', 'LICENSE-APACHE', 'COPYING.LESSER', 'COPYING.custom']) {
    const fixture = await workspace(t);
    await fixture.write('package.json', '{"license":"MIT"}');
    await fixture.write(path, await mit());
    const report = await fixture.inspect();
    assert.deepEqual(findings(report), []);
    assert.equal(report.measurements.find(row => row.definition === checkedProjectLicense)?.path, path);
  }
});

test('a scoped manifest can select an explicitly named license document', async t => {
  const fixture = await workspace(t);
  await fixture.write('package.json', '{"license":"SEE LICENSE IN docs/terms"}');
  await fixture.write('docs/terms', 'Private terms agreed on request.');
  await fixture.write('samples/fake/LICENSE', 'Sample data');
  const report = await fixture.inspect();
  assert.deepEqual(findings(report), []);
  assert.equal(report.measurements.find(row => row.definition === checkedProjectLicense)?.path, 'package.json');
  const product = report.pluginData?.products['repometry.project-license-result/v1']?.[0]?.value;
  assert.deepEqual((product as { evidence?: unknown })?.evidence, [{ path: 'docs/terms', kind: 'unknown' }]);
  assert.deepEqual(findings(await fixture.inspect(['docs/**'])).map(({ anchor }) => anchor), ['missing-root']);
  for (const path of ['../outside', 'C:/absolute/license', 'docs\\terms']) {
    await fixture.write('package.json', JSON.stringify({ license: 'SEE LICENSE IN ' + path }));
    assert.deepEqual(findings(await fixture.inspect()).map(({ anchor }) => anchor), ['missing-root']);
  }
});

test('matching workspace paths include members and leave unrelated samples uninspected', async t => {
  const fixture = await workspace(t);
  await fixture.write('package.json', '{"private":true,"workspaces":["modules/*","!modules/excluded"]}');
  await fixture.write('modules/member/package.json', '{"license":"MIT"}');
  await fixture.write('modules/member/LICENSE', await mit());
  for (const directory of ['sample', 'samples', 'spec', 'demo', 'e2e', '__mocks__', 'playground', 'modules/excluded', 'modules/member/demo']) {
    await fixture.write(directory + '/package.json', '{"license":"Apache-2.0"}');
    await fixture.write(directory + '/LICENSE', 'Unrelated fixture');
  }
  assert.deepEqual(findings(await fixture.inspect()), []);
});

test('supplemental license files do not change the working-tree identity', async () => {
  const source = { path: 'main.js', bytes: Buffer.from('export const answer = 42;\n') };
  const license = { path: 'LICENSE', bytes: Buffer.from(await mit()) };
  const before = workingSnapshot([source]);
  const after = workingSnapshot([source], [license]);
  assert.deepEqual(after.subject, before.subject);
  assert.deepEqual(after.supplementalFiles, [license]);
});

test('third-party, header and notice files cannot fulfill a project license declaration implicitly', async t => {
  const fixture = await workspace(t);
  await fixture.write('package.json', '{"license":"MIT"}');
  for (const path of ['LICENSE-3RD-PARTY.txt', 'LICENSE-THIRD-PARTY.md', 'license-header.txt', 'NOTICE-MIT']) {
    await fixture.write(path, await mit());
  }
  assert.deepEqual(findings(await fixture.inspect()).map(({ anchor }) => anchor), ['missing-root']);
});

test('MIT headings and copyright variations still expose a real disagreement', async t => {
  const fixture = await workspace(t);
  const body = (await mit()).replace(/^\s*MIT License\s*/i, '');
  await fixture.write('package.json', '{"license":"ISC"}');
  for (const heading of ['The MIT License (MIT)', '# MIT License', '']) {
    await fixture.write('LICENSE', heading + '\n\n' + body);
    const report = await fixture.inspect();
    assert.deepEqual(findings(report).map(({ anchor }) => anchor), ['manifest-disagrees'], heading);
  }
});

test('license fingerprints identify Apache appendices and common filled-in copyrights', async t => {
  const fixture = await workspace(t);
  // Apache uses before-after-hook v2.2.3. The other texts use SPDX License List 3.29.0.
  for (const id of ['Apache-2.0', 'ISC', 'BSD-3-Clause', 'GPL-3.0-only', 'LGPL-3.0-only']) {
    const text = await readFile(resolve('src/test/resources/legal', id + '.txt'), 'utf8');
    await fixture.write('LICENSE', text);
    await fixture.write('package.json', JSON.stringify({ license: id }));
    const report = await fixture.inspect();
    assert.deepEqual(findings(report), [], id);
    const product = report.pluginData?.products['repometry.project-license-result/v1']?.[0]?.value;
    const [document] = (product as { evidence: Array<{ kind: string; ids?: string[] }> }).evidence;
    assert.equal(document?.kind, 'identified', id);
    assert.ok(document.ids?.includes(id), id);
    await fixture.write('package.json', '{"license":"MIT"}');
    assert.deepEqual(findings(await fixture.inspect()).map(({ anchor }) => anchor), ['manifest-disagrees'], id);
  }
});

test('only a public npm root needs a license when its declaration is absent', async t => {
  const fixture = await workspace(t);
  const root = { name: 'published', workspaces: ['packages/*'] };
  await fixture.write('package.json', JSON.stringify({ ...root, private: true }));
  await fixture.write('packages/member/package.json', '{"name":"member"}');
  await fixture.write('samples/fixture/package.json', '{"name":"fixture"}');
  assert.deepEqual(findings(await fixture.inspect()), []);
  await fixture.write('package.json', JSON.stringify(root));
  assert.deepEqual(findings(await fixture.inspect()).map(({ path, anchor }) => [path, anchor]), [['package.json', 'missing-root']]);
  await fixture.write('package.json', JSON.stringify({ ...root, license: 'UNLICENSED' }));
  assert.deepEqual(findings(await fixture.inspect()), []);
  await fixture.write('package.json', JSON.stringify(root));
  await fixture.write('LICENSE', await mit());
  assert.deepEqual(findings(await fixture.inspect()), []);
});
