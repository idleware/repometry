import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, open, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { matchesPackageArchive, packageEntries, packageText, readPackageFile } from '@repometry/inspections/internal/legal/package-store-fs.js';
import { inspect } from '../../main/ts/compose/inspect.js';
import { dependencyDetails } from '@repometry/report/internal/json/projections/dependencies.js';
import { decodeDependencies, dependencyText, encodeDependencies } from './helpers/dependency-files.js';
import { LocalReportStore } from '@repometry/report/internal/json/store/local-store.js';
import { readReport } from '@repometry/report/internal/json/validation/report.js';

test('the CLI resolves offline package licenses without adding packages to a lockfile graph', async t => {
  const fixture = await mkdtemp(join(tmpdir(), 'repometry-package-stores-'));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  const directory = join(fixture, 'project');
  const output = join(directory, '.repometry', 'data');
  const home = join(fixture, 'home');
  const cargo = join(fixture, 'cargo');
  const nuget = join(fixture, 'nuget');
  const gradle = join(fixture, 'gradle');
  setTestEnvironment(t, { HOME: home, USERPROFILE: home, CARGO_HOME: cargo, NUGET_PACKAGES: nuget, GRADLE_USER_HOME: gradle, VIRTUAL_ENV: '' });

  const mit = await readFile(join('..', '..', 'LICENSE'), 'utf8');
  const crate = 'cached crate contents';
  const packageArchive = 'cached nupkg contents';
  const checksum = createHash('sha256').update(crate).digest('hex');
  const contentHash = createHash('sha512').update(packageArchive).digest('base64');
  const cargoLock = ['version = 3', ...['valid', 'wrong', 'file'].flatMap(name => [
    '[[package]]', 'name = "' + name + '"', 'version = "1.0.0"',
    'source = "registry+https://github.com/rust-lang/crates.io-index"', 'checksum = "' + checksum + '"',
  ])].join('\n');
  const registry = 'index.crates.io-a1b2';
  const cargoRegistry = join(cargo, 'registry');
  const nugetEntry = { type: 'Direct', requested: '[1.0.0, )', resolved: '1.0.0', contentHash };
  const pythonMetadata = (name: string, ...headers: string[]) =>
    ['Metadata-Version: 2.4', 'Name: ' + name, 'Version: 1.0.0', ...headers, '', 'License-Expression: BSD-2-Clause'].join('\n');
  const python = join(directory, 'py', '.venv', 'lib', 'python3.12', 'site-packages');
  const pipenvLock = { _meta: { 'pipfile-spec': 6 }, default: Object.fromEntries(['sample-pkg', 'packaged', 'legacy', 'guess', 'named', 'classified', 'missing'].map(name =>
    [name, { version: '==1.0.0', hashes: ['sha256:' + checksum] }])) };
  const pom = (artifact: string, licenses: string) => '<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0</modelVersion>'
    + '<groupId>example.test</groupId><artifactId>' + artifact + '</artifactId><version>1.0.0</version>'
    + '<licenses>' + licenses + '</licenses></project>';
  await Promise.all([
    put(join(directory, 'Cargo.lock'), cargoLock),
    put(join(cargoRegistry, 'src', registry, 'valid-1.0.0', 'Cargo.toml'), '[package]\nlicense = "MIT OR Apache-2.0"'),
    put(join(cargoRegistry, 'src', registry, 'wrong-1.0.0', 'Cargo.toml'), '[package]\nlicense = "MIT"'),
    put(join(cargoRegistry, 'src', registry, 'file-1.0.0', 'Cargo.toml'), '[package]\nlicense-file = "docs/COPYING"'),
    put(join(cargoRegistry, 'src', registry, 'file-1.0.0', 'docs', 'COPYING'), mit),
    put(join(cargoRegistry, 'cache', registry, 'valid-1.0.0.crate'), crate),
    put(join(cargoRegistry, 'cache', registry, 'wrong-1.0.0.crate'), 'different contents'),
    put(join(cargoRegistry, 'cache', registry, 'file-1.0.0.crate'), crate),
    put(join(directory, 'py', 'Pipfile.lock'), JSON.stringify(pipenvLock)),
    put(join(python, 'sample_pkg-1.0.0.dist-info', 'METADATA'), pythonMetadata('Sample_Pkg', 'License-Expression: MIT', 'License: GPL-3.0-only')),
    put(join(python, 'packaged-1.0.0.dist-info', 'METADATA'), pythonMetadata('packaged', 'License-File: docs/COPYING')),
    put(join(python, 'packaged-1.0.0.dist-info', 'licenses', 'docs', 'COPYING'), mit),
    put(join(python, 'legacy-1.0.0.dist-info', 'METADATA'), pythonMetadata('legacy', 'License: MIT')),
    put(join(python, 'guess-1.0.0.dist-info', 'METADATA'), pythonMetadata('guess', 'License: misleading', 'Classifier: License :: OSI Approved :: ISC License (ISCL)')),
    // Known license names and classifiers are declarations in SPDX.
    put(join(python, 'named-1.0.0.dist-info', 'METADATA'), pythonMetadata('named', 'License: MIT License')),
    put(join(python, 'classified-1.0.0.dist-info', 'METADATA'), pythonMetadata('classified',
      'Classifier: License :: OSI Approved :: GNU General Public License v2 or later (GPLv2+)')),
    put(join(python, 'missing-2.0.0.dist-info', 'METADATA'), pythonMetadata('missing', 'License-Expression: MIT').replace('1.0.0', '2.0.0')),
    put(join(directory, 'gradle.lockfile'), 'example.test:local:1.0.0=runtimeClasspath\nexample.test:gradle:1.0.0=testRuntimeClasspath\n'),
    put(join(home, '.m2', 'repository', 'example', 'test', 'local', '1.0.0', 'local-1.0.0.pom'),
      pom('local', '<license><name>The Apache Software License, Version 2.0</name><url>https://www.apache.org/licenses/LICENSE-2.0.txt</url></license>')),
    put(join(gradle, 'caches', 'modules-2', 'files-2.1', 'example.test', 'gradle', '1.0.0', 'd1', 'gradle-1.0.0.pom'),
      pom('gradle', '<license><url>https://spdx.org/licenses/MIT.html</url></license><license><name>BSD-2-Clause</name></license>')),
    put(join(directory, 'packages.lock.json'), JSON.stringify({ version: 1, dependencies: { net8: { Example: nugetEntry, Unverified: nugetEntry } } })),
    put(join(nuget, 'example', '1.0.0', 'example.nuspec'),
      '<package xmlns="http://schemas.microsoft.com/packaging/2013/05/nuspec.xsd"><metadata><id>Example</id><version>1.0.0</version><license type="file">docs/COPYING</license></metadata></package>'),
    put(join(nuget, 'example', '1.0.0', 'docs', 'COPYING'), mit),
    put(join(nuget, 'example', '1.0.0', 'example.1.0.0.nupkg'), packageArchive),
    put(join(nuget, 'unverified', '1.0.0', 'unverified.nuspec'),
      '<package><metadata><id>Unverified</id><version>1.0.0</version><license type="expression">MIT</license></metadata></package>'),
    put(join(fixture, 'outside', 'METADATA'), pythonMetadata('missing', 'License-Expression: MIT')),
  ]);
  await symlink(join(fixture, 'outside'), join(python, 'missing-1.0.0.dist-info'), 'dir');

  const report = await inspect({ directory, output, source: { workingTree: true } });
  const saved = readReport(await new LocalReportStore(output).read(report.subject));
  const dependencies = dependencyDetails(saved);
  assert.ok(dependencies);
  const wire = encodeDependencies(dependencies);
  assert.equal(dependencies.schema, 'urn:repometry:schema:viewer-dependencies:3');
  assert.deepEqual(encodeDependencies(decodeDependencies(wire)), wire);
  assert.throws(() => decodeDependencies({ ...wire, index: wire.index.replace('viewer-dependencies:3', 'viewer-dependencies:2') }), /flags/);
  const inputs = decodeDependencies(wire).inputs;
  assert.deepEqual(inputs.map(({ path, facts, packages }) =>
    [path, facts.includes('license'), packages.map(({ name, license, licenseSource }) => [name, license, licenseSource])]), [
    ['Cargo.lock', true, [['file', 'MIT', 'package-store-fingerprint'], ['valid', 'MIT OR Apache-2.0', 'package-store-declaration'], ['wrong', undefined, undefined]]],
    ['gradle.lockfile', true, [['gradle', 'BSD-2-Clause OR MIT', 'package-store-declaration'], ['local', 'Apache-2.0', 'package-store-declaration']]],
    ['packages.lock.json', true, [['Example', 'MIT', 'package-store-fingerprint'], ['Unverified', undefined, undefined]]],
    ['py/Pipfile.lock', true, [['classified', 'GPL-2.0-or-later', 'package-store-declaration'], ['guess', 'ISC', 'package-store-declaration'],
      ['legacy', 'MIT', 'package-store-declaration'], ['missing', undefined, undefined], ['named', 'MIT', 'package-store-declaration'],
      ['packaged', 'MIT', 'package-store-fingerprint'], ['sample-pkg', 'MIT', 'package-store-declaration']]],
  ]);
  assert.ok(!dependencyText(wire).includes(fixture));
  assert.ok(!JSON.stringify(saved).includes(fixture));
  assert.deepEqual(saved.findings?.filter(({ category }) => category === 'legal').map(({ rule, message }) => [rule, message]), [
    ['unverified-dependencies', 'No license data for 1 cargo dependency in this lockfile. Run cargo fetch, or import an SBOM, to check the licenses.'],
    ['unverified-dependencies', 'No license data for 1 nuget dependency in this lockfile. Run dotnet restore, or import an SBOM, to check the licenses.'],
    ['unverified-dependencies', 'No license data for 1 pypi dependency in this lockfile. Run pipenv sync, or import an SBOM, to check the licenses.'],
  ]);
});

async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

function setTestEnvironment(t: TestContext, environment: Readonly<Record<string, string>>): void {
  for (const [key, value] of Object.entries(environment)) {
    const before = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (before === undefined) delete process.env[key];
      else process.env[key] = before;
    });
  }
}

test('Ruby, Pub, Hex and Swift use locked versions, sources and revisions from local stores', async t => {
  const fixture = await mkdtemp(join(tmpdir(), 'repometry-extra-stores-'));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  const directory = join(fixture, 'project');
  const output = join(directory, '.repometry', 'data');
  const pub = join(fixture, 'pub');
  const hex = join(fixture, 'hex');
  const gem = join(fixture, 'gem');
  const home = join(fixture, 'home');
  setTestEnvironment(t, { HOME: home, USERPROFILE: home, GEM_HOME: gem, GEM_PATH: '', BUNDLE_PATH: '',
    XDG_DATA_HOME: join(home, '.local', 'share'), PUB_CACHE: pub, HEX_HOME: '', MIX_XDG: '1', XDG_CACHE_HOME: hex });
  const mit = await readFile(join('..', '..', 'LICENSE'), 'utf8');
  const archive = 'test archive';
  const digest = createHash('sha256').update(archive).digest('hex');
  const revision = 'a'.repeat(40);
  const wrongRevision = 'b'.repeat(40);
  const bundler = ['GEM', '  remote: https://rubygems.org/', '  specs:', '    platform_gem (1.0.0)',
    '    platform_gem (1.0.0-x86_64-linux)', '    unknown_gem (1.0.0)', '', 'PLATFORMS', '  ruby', '  x86_64-linux',
    '', 'DEPENDENCIES', '  platform_gem', '  unknown_gem', '', 'CHECKSUMS',
    '  platform_gem (1.0.0-x86_64-linux) sha256=' + digest, ''].join('\n');
  const pubLock = ['packages:', ...['official', 'private', 'stale'].flatMap(name => ['  ' + name + ':',
    '    dependency: transitive', '    description:', '      name: ' + name, '      sha256: ' + digest,
    '      url: https://pub.dev' + (name === 'private' ? '/other' : ''), '    source: hosted', '    version: 1.0.0'])].join('\n');
  const mix = ['%{', '  "alias": {:hex, :artifact, "1.0.0", "' + digest + '", [:mix], [], "hexpm", "' + digest + '"},',
    '  "other": {:hex, :other, "1.0.0", "' + digest + '", [:mix], [], "hexpm", "' + digest + '"},',
    '  "private": {:hex, :private, "1.0.0", "' + digest + '", [:mix], [], "hexpm:organization", "' + digest + '"},', '}'].join('\n');
  const swift = JSON.stringify({ version: 3, pins: ['checkout', 'wrong', 'unverified'].map(identity => ({
    identity, kind: 'remoteSourceControl', location: 'https://example.test/packages/' + identity,
    state: { version: '1.0.0', ...(identity === 'unverified' ? {} : { revision: identity === 'wrong' ? wrongRevision : revision }) },
  })) });
  const gemspec = (name: string, license: string) => ['# -*- encoding: utf-8 -*-',
    'Gem::Specification.new do |package|', '  package.name = "' + name + '".freeze',
    '  package.version = %q{1.0.0}.freeze', '  ' + license, 'end'].join('\n');
  await Promise.all([
    put(join(directory, 'ruby', 'Gemfile.lock'), bundler),
    put(join(directory, 'ruby', 'vendor', 'bundle', 'ruby', '3.3.0', 'specifications', 'platform_gem-1.0.0.gemspec'),
      gemspec('platform_gem', "package.licenses = ['MIT License',\n    %q{Apache-2.0}.freeze]")),
    put(join(gem, 'specifications', 'platform_gem-1.0.0-x86_64-linux.gemspec'), gemspec('platform_gem', 'package.license = "ISC"')),
    put(join(gem, 'cache', 'platform_gem-1.0.0-x86_64-linux.gem'), archive),
    put(join(gem, 'specifications', 'unknown_gem-1.0.0.gemspec'), gemspec('unknown_gem', 'package.license = ENV.fetch("LICENSE")')),
    put(join(directory, 'pubspec.lock'), pubLock),
    ...['official', 'private', 'stale'].flatMap(name => [
      put(join(pub, 'hosted', 'pub.dev', name + '-1.0.0', 'LICENSE'), mit),
      put(join(pub, 'hosted-hashes', 'pub.dev', name + '-1.0.0.sha256'), name === 'stale' ? '0'.repeat(64) : digest),
    ]),
    put(join(directory, 'elixir', 'mix.lock'), mix),
    put(join(directory, 'elixir', 'deps', 'alias', 'hex_metadata.config'),
      '{<<"name">>,<<"artifact">>}.\n{<<"version">>,<<"1.0.0">>}.\n{<<"licenses">>,[<<"ISC License">>]}.\n'
      + '{<<"description">>,<<"A text mentioning a fake . Erlang term">>}.\n'),
    put(join(directory, 'elixir', 'deps', 'other', 'hex_metadata.config'),
      '{"name","other"}.\n{"version","2.0.0"}.\n{"licenses",["MIT"]}.\n'),
    put(join(hex, 'hex', 'packages', 'hexpm', 'artifact-1.0.0.tar'), archive),
    put(join(hex, 'hex', 'packages', 'hexpm', 'other-1.0.0.tar'), archive),
    put(join(directory, 'elixir', 'deps', 'private', 'hex_metadata.config'),
      '{"name","private"}.\n{"version","1.0.0"}.\n{"licenses",["unknown old name"]}.\n'),
    put(join(directory, 'elixir', 'deps', 'private', 'LICENSE'), mit),
    put(join(hex, 'hex', 'packages', process.platform === 'win32' ? 'hexpm-organization' : 'hexpm:organization', 'private-1.0.0.tar'), archive),
    put(join(directory, 'swift', 'Package.resolved'), swift),
    ...['checkout', 'wrong', 'unverified'].flatMap(name => [
      put(join(directory, 'swift', '.build', 'checkouts', name, '.git', 'HEAD'), revision + '\n'),
      put(join(directory, 'swift', '.build', 'checkouts', name, 'LICENSE'), mit),
    ]),
  ]);
  const report = await inspect({ directory, output, source: { workingTree: true } });
  const saved = readReport(await new LocalReportStore(output).read(report.subject));
  const details = dependencyDetails(saved);
  assert.ok(details);
  const wire = dependencyText(encodeDependencies(details));
  const inputs = decodeDependencies(encodeDependencies(details)).inputs;
  assert.deepEqual(inputs.map(({ path, packages }) =>
    [path, packages.map(({ name, license, licenseSource }) => [name, license, licenseSource])]), [
    ['elixir/mix.lock', [['artifact', 'ISC', 'package-store-declaration'], ['other', undefined, undefined],
      ['private', 'MIT', 'package-store-fingerprint']]],
    ['pubspec.lock', [['official', 'MIT', 'package-store-fingerprint'], ['private', undefined, undefined], ['stale', undefined, undefined]]],
    ['ruby/Gemfile.lock', [['platform_gem', 'Apache-2.0 AND MIT', 'package-store-declaration'],
      ['platform_gem', 'ISC', 'package-store-declaration'], ['unknown_gem', undefined, undefined]]],
    ['swift/Package.resolved', [['checkout', 'MIT', 'package-store-fingerprint'], ['unverified', undefined, undefined], ['wrong', undefined, undefined]]],
  ]);
  assert.ok(!wire.includes(fixture) && !wire.includes(revision));
  assert.ok(!JSON.stringify(saved).includes(fixture) && !JSON.stringify(saved).includes('sourceRevision') && !JSON.stringify(saved).includes('installName'));
  const missing = saved.findings?.filter(({ rule }) => rule === 'unverified-dependencies') ?? [];
  assert.deepEqual(missing.map(({ path, message }) => [path, message.split('Run ')[1]?.split(',')[0]]), [
    ['elixir/mix.lock', 'mix deps.get'], ['pubspec.lock', 'dart pub get'], ['ruby/Gemfile.lock', 'bundle install'],
    ['swift/Package.resolved', 'swift package resolve'],
  ]);
});

async function storeDirectory(t: TestContext): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'repometry-package-fs-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('a package file that is not valid UTF-8 or holds binary content is not read as text', async t => {
  const directory = await storeDirectory(t);
  await Promise.all([writeFile(join(directory, 'text'), 'Licensed \u00e9'), writeFile(join(directory, 'latin1'), Buffer.from([0x4d, 0x49, 0x54, 0xe9, 0xff])),
    writeFile(join(directory, 'binary'), Buffer.from([0x4d, 0x00, 0x49]))]);
  assert.equal(await packageText(join(directory, 'text')), 'Licensed \u00e9');
  assert.equal(await packageText(join(directory, 'latin1')), undefined);
  assert.equal(await packageText(join(directory, 'binary')), undefined);
  assert.equal(await packageText(join(directory, 'missing')), undefined);
});

test('package store reads decline a size limit, a directory and a path that goes through a link', async t => {
  const directory = await storeDirectory(t);
  await writeFile(join(directory, 'file'), 'abcd');
  await symlink(join(directory, 'file'), join(directory, 'link'));
  assert.equal((await readPackageFile(join(directory, 'file'), 4))?.toString(), 'abcd');
  assert.equal(await readPackageFile(join(directory, 'file'), 3), undefined);
  assert.equal(await readPackageFile(directory, 100), undefined);
  assert.equal(await readPackageFile(join(directory, 'link'), 100), undefined);
  assert.deepEqual(await packageEntries(directory, 'file'), ['file']);
  assert.equal(await packageEntries(join(directory, 'link'), 'file'), undefined);
});

test('package store reads that fail halfway report nothing instead of throwing', async t => {
  const directory = await storeDirectory(t);
  await writeFile(join(directory, 'file'), 'abcd');
  const handle = await open(join(directory, 'file'));
  t.after(() => handle.close());
  t.mock.method(Object.getPrototypeOf(handle) as { read(): Promise<unknown> }, 'read', async () => { throw new Error('EIO'); });
  assert.equal(await readPackageFile(join(directory, 'file'), 100), undefined);
  assert.equal(await matchesPackageArchive(join(directory, 'file'), 'sha256:' + '0'.repeat(64)), false);
});

test('a package archive matches only an exact sha256 or sha512 digest of its whole content', async t => {
  const directory = await storeDirectory(t);
  const path = join(directory, 'archive');
  await writeFile(path, 'archive bytes');
  const sha256 = createHash('sha256').update('archive bytes').digest('hex');
  const sha512 = createHash('sha512').update('archive bytes').digest('base64');
  assert.equal(await matchesPackageArchive(path, 'sha256:' + sha256.toUpperCase()), true);
  assert.equal(await matchesPackageArchive(path, 'sha512:' + sha512), true);
  assert.equal(await matchesPackageArchive(path, 'sha256:' + '0'.repeat(64)), false);
  assert.equal(await matchesPackageArchive(path, 'md5:' + sha256), false);
  assert.equal(await matchesPackageArchive(path, 'sha256'), false);
  assert.equal(await matchesPackageArchive(join(directory, 'missing'), 'sha256:' + sha256), false);
});
