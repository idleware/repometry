import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { checkedForeignCode } from '@repometry/core/internal/model/foreign-code.js';
import { legalSummary } from '@repometry/core/internal/model/quality-summary.js';
import { foreignCodeInventory, hasVendorLicenseBanner } from '../../main/ts/api/git/foreign-code.js';
import { readGitCommit, trackedRegularPaths } from '../../main/ts/api/git/git.js';
import { sourceExclusionMatcher } from '@repometry/core/internal/profile/exclusions.js';
import { analyzeSnapshot } from '../../main/ts/compose/analyze-snapshot.js';
import { languageRegistry } from '../../main/ts/compose/languages.js';
import { inspect } from '../../main/ts/compose/inspect.js';
import { checkNotices } from '@repometry/inspections/internal/legal/notices.js';
import { headerSummary, LocalReportStore } from '@repometry/report/internal/json/store/local-store.js';
import { validateSummaryIndex } from '@repometry/report/internal/json/validation/summary-validation.js';

test('binary licenses can be inherited from the root while vendor licenses stop at the vendor root', () => {
  const result = checkNotices({
    binaries: ['engine/ocaml.wasm', 'tools/module.so'],
    vendored: ['vendor/good/src/lib.js', 'vendor/missing/src/one.js', 'vendor/missing/src/two.js', 'third-party/inside/index.js'],
    licensePaths: ['LICENSE', 'engine/tree-sitter-ocaml.LICENSE', 'vendor/good/COPYING', 'third-party/LICENCE.txt'],
  });
  assert.deepEqual(result.findings.map(({ path, anchor, level }) => [path, anchor, level]), [
    ['vendor/missing/src/one.js', 'vendor/missing', 'low'],
  ]);
  assert.deepEqual(result.measurements, [{ definition: checkedForeignCode, target: 'repository', value: 6 }]);

  const missing = checkNotices({ binaries: ['tools/module.so'], vendored: [], licensePaths: ['unrelated/LICENSE'] });
  assert.deepEqual(missing.findings.map(({ path, level }) => [path, level]), [['tools/module.so', 'low']]);
});

test('a large path inventory selects executable artifacts and ignores ordinary binary assets', () => {
  const staticAssets = Array.from({ length: 10_000 }, (_, i) =>
    `assets/${i}.png`);
  const binaryExtensions = ['wasm', 'so', 'DLL', 'dylib', 'a', 'lib', 'o', 'node', 'exe', 'jar', 'war', 'class', 'pyd'];
  const binaries = binaryExtensions.map(extension => 'engine/asset.' + extension);
  const paths = [...staticAssets, 'assets/logo.jpg', 'assets/regular.woff', 'assets/regular.woff2',
    'docs/spec.pdf', 'downloads/archive.zip', 'data/seed.bin', 'audio/sample.mp3',
    'engine/engine.LICENSE', 'third_party/a/main.js', 'third_party/a/LICENSE', 'external/filtered/helper.so', ...binaries];
  let visits = 0;
  const inventory = foreignCodeInventory(paths, path => {
    visits++;
    return !path.startsWith('external/filtered/');
  });
  assert.equal(visits, paths.length);
  assert.deepEqual(inventory, { binaries: binaries.sort(), vendored: ['third_party/a/main.js'],
    licensePaths: ['engine/engine.LICENSE', 'third_party/a/LICENSE'] });
  assert.equal(foreignCodeInventory(staticAssets, () => true), undefined);
});

test('vendor folders containing only images and fonts do not claim foreign code', () => {
  assert.equal(foreignCodeInventory(['vendor/lib/logo.png', 'vendor/lib/font.woff2', 'vendor/lib/data.json'], () => true), undefined);
});

test('tracked package-manager directories do not produce vendored-code findings', () => {
  const cases = [
    ['go.mod', 'vendor/modules.txt', 'vendor/example/lib/index.go', 'vendor/example/lib/LICENSE'],
    ['composer.lock', 'vendor/composer/installed.json', 'vendor/autoload.php', 'vendor/example/lib/main.php'],
    ['Gemfile.lock', 'vendor/bundle/ruby/lib.rb', 'vendor/bundle/native.so'],
    ['mix.lock', 'mix.exs', 'deps/example/thing.ex', 'deps/example/priv/native.so'],
  ];
  for (const paths of cases) assert.equal(foreignCodeInventory(paths, () => true), undefined, paths[0]);
});

test('REUSE license text protects its component and leaves a sibling unlicensed', () => {
  const inventory = foreignCodeInventory(['vendor/good/LICENSES/MIT.txt', 'vendor/good/src/lib.js',
    'vendor/missing/lib.c', 'external/lib.js', 'deps/lib.js'], () => true);
  assert.ok(inventory);
  assert.deepEqual(checkNotices(inventory).findings.map(({ path }) => path), ['vendor/missing/lib.c']);
});

test('a Gradle wrapper jar is excluded in root and nested Gradle projects', () => {
  const paths = ['gradle/wrapper/gradle-wrapper.jar', 'child/gradle/wrapper/gradle-wrapper.jar'];
  assert.equal(foreignCodeInventory(paths, () => true), undefined);
  const inventory = foreignCodeInventory([...paths, 'embedded/runner.jar'], () => true);
  assert.deepEqual(inventory?.binaries, ['embedded/runner.jar']);
});

test('ordinary deps and external directories do not imply vendored code', () => {
  assert.equal(foreignCodeInventory(['deps/app/index.js', 'external/client/main.c'], () => true), undefined);
});

test('Git index paths exclude links, submodules and unmerged entries', () => {
  const sha = 'a'.repeat(40);
  const sha256 = 'b'.repeat(64);
  const listing = [
    `100644 ${sha} 0\tbin/ordinary.wasm`,
    `100755 ${sha256} 0\tbin/two\tparts.exe`,
    `120000 ${sha} 0\tbin/link.so`,
    `160000 ${sha} 0\tdeps/submodule`,
    `100644 ${sha} 2\tbin/conflict.so`,
  ].join('\0') + '\0';
  assert.deepEqual(trackedRegularPaths(listing), ['bin/ordinary.wasm', 'bin/two\tparts.exe']);
});

test('foreign code alone runs a Legal inspection and persists its commit summary', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-notices-store-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const source = { subject: { kind: 'commit' as const, id: 'a'.repeat(40) }, files: [] };
  const report = await analyzeSnapshot({ excludedOutput: null, snapshot: { ...source,
    foreignCode: { binaries: ['bin/module.wasm'], vendored: [], licensePaths: [] } } }, languageRegistry([]));
  assert.equal(report.status, 'complete');
  const legal = { checked: 0, inputs: 0, grade: 'B', low: 1, medium: 0, high: 0, unknown: 0 };
  assert.deepEqual(legalSummary(report), legal);
  assert.deepEqual(report.findings?.map(({ tool, rule, category }) => [tool, rule, category]),
    [['notices', 'unlicensed-vendored-code', 'legal']]);
  const store = new LocalReportStore(directory);
  await store.save(report);
  assert.equal(JSON.stringify(await store.read(report.subject)), JSON.stringify(report));
  const rows = await store.listSummaries();
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0]?.quality.legal, legal);
  const rawReport = await readFile(join(directory, 'commits', report.subject.id, 'report.json'), 'utf8');
  assert.deepEqual(headerSummary(rawReport, report.subject.id), rows[0]);
  const index: unknown = JSON.parse(await readFile(join(directory, 'summary.json'), 'utf8'));
  assert.ok(validateSummaryIndex(index));
  assert.deepEqual(index.commits.map(({ sha, quality }) => [sha, quality.legal]), [[report.subject.id, legal]]);

  const empty = await analyzeSnapshot({ excludedOutput: null, snapshot: source }, languageRegistry([]));
  assert.equal(legalSummary(empty), undefined);
  assert.ok(!empty.pluginData?.rules.some(plugin => plugin.plugin === 'notices'));
});

test('a minified vendor file needs an actual leading license comment', () => {
  assert.equal(hasVendorLicenseBanner(Buffer.from('/*! library v1 | Released under the MIT License */ const x=1;')), true);
  assert.equal(hasVendorLicenseBanner(Buffer.from('/*! SPDX-License-Identifier: MIT */ const x=1;')), true);
  assert.equal(hasVendorLicenseBanner(Buffer.from('/*! Copyright 2030 Example Maintainers */ const x=1;')), false);
  assert.equal(hasVendorLicenseBanner(Buffer.from('const info="MIT License"; /* SPDX-License-Identifier: MIT */')), false);
});

test('working-tree notices group tracked binaries, skip wrappers and fixtures, and honor vendor banners', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-notice-fixtures-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const git = promisify(execFile);
  await git('git', ['init', '--quiet', directory]);
  const paths = ['lib/a.jar', 'lib/b.jar', 'lib/c.jar', 'lib/d.jar', '.mvn/wrapper/maven-wrapper.jar',
    'gradle/wrapper/gradle-wrapper.jar', 'test/fixtures/sample.class', 'public/vendor/lib/a.min.js', 'public/vendor/lib/b.min.js'];
  for (const path of paths) {
    const absolute = join(directory, path);
    await mkdir(dirname(absolute), { recursive: true });
    const bytes = path.endsWith('a.min.js') ? '/*! @license MIT */ let x=1;' : path.endsWith('.js') ? 'let x=2;' : Buffer.of(0);
    await writeFile(absolute, bytes);
  }
  await git('git', ['add', '--', ...paths], { cwd: directory });
  const request = { directory, output: join(directory, '.repometry/data'), source: { workingTree: true } as const };
  const notices = ((await inspect(request)).findings ?? []).filter(({ tool }) => tool === 'notices');
  assert.deepEqual(notices.map(({ path, anchor }) => [path, anchor]), [['lib/a.jar', 'lib'], ['public/vendor/lib/b.min.js', 'public/vendor/lib']]);
  assert.match(notices[0]!.message, /4 tracked binaries.*a\.jar, b\.jar, c\.jar/);
  const excluded = (await inspect({ ...request, exclude: ['lib/**', 'public/vendor/lib/b.min.js'] })).findings;
  assert.ok(!excluded?.some(({ tool }) => tool === 'notices'));
});

test('commit snapshots read vendor headers without adding vendor files to source metrics', { skip: process.platform === 'win32' }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-notice-commit-'));
  const originalPath = process.env.PATH;
  t.after(async () => {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    await rm(directory, { force: true, recursive: true });
  });
  const paths = [
    ['public/vendor/lib/b.min.js', '/*!\n * Lib v1\n * Released under the MIT license\n */\nconst b=1;'],
    ['public/vendor/lib/c.min.js', '/** @license Lib v1 MIT */ const c=1;'],
    ['public/vendor/lib/d.min.js', '/* SPDX-License-Identifier: MIT */ const d=1;'],
    ['public/vendor/lib/jquery.min.js', '/*! jQuery v3.7.1 | (c) OpenJS Foundation | jquery.org/license */ const j=1;'],
    ['public/vendor/lib/unlicensed.min.js', 'const u=1;'],
    ['src/main.js', 'export const x=1;'],
  ];
  const entries = paths.map(([path, text], index) => ({ path, text, oid: String(index + 1).repeat(40) }));
  const fakeGit = [
    '#!/usr/bin/env node',
    'const fs = require("node:fs");',
    'const entries = ' + JSON.stringify(entries) + ';',
    'const [,, ...args] = process.argv;',
    'if (args.includes("rev-parse")) process.stdout.write("a".repeat(40) + "\\n");',
    'else if (args.includes("ls-tree")) for (const e of entries) {',
    '  process.stdout.write("100644 blob " + e.oid + " " + Buffer.byteLength(e.text) + "\\t" + e.path + "\\0");',
    '} else if (args.includes("cat-file")) for (const oid of fs.readFileSync(0, "utf8").trim().split("\\n")) {',
    '  const e = entries.find(entry => entry.oid === oid);',
    '  process.stdout.write(e.oid + " blob " + Buffer.byteLength(e.text) + "\\n" + e.text + "\\n");',
    '} else process.exitCode = 1;',
  ].join('\n');
  await writeFile(join(directory, 'git'), fakeGit, { mode: 0o755 });
  process.env.PATH = [directory, dirname(process.execPath), originalPath].filter(Boolean).join(delimiter);
  const snapshot = await readGitCommit(directory, 'HEAD', {
    excludes: sourceExclusionMatcher([]), isSource: path => path.endsWith('.js'), foreignCode: () => true,
  });
  assert.deepEqual(snapshot.inventory?.map(({ path }) => path), ['src/main.js']);
  assert.deepEqual(snapshot.files.map(({ path }) => path), ['src/main.js']);
  assert.ok(snapshot.foreignCode);
  assert.deepEqual(snapshot.foreignCode.licensedHeaders, paths.slice(0, 4).map(([path]) => path));
  assert.deepEqual(checkNotices(snapshot.foreignCode).findings.map(({ path }) => path), ['public/vendor/lib/unlicensed.min.js']);
});
