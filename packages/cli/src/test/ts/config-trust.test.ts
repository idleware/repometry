import { Ajv2020 } from 'ajv/dist/2020.js';
import configSchema from '../../main/resources/report/json/config-v2.schema.json' with { type: 'json' };
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { GitBlobReader } from '../../main/ts/api/git/git.js';
import type { Invocation } from '../../main/ts/cli/arguments.js';
import { parseConfig, readReviewConfig } from '../../main/ts/cli/config.js';
import { configuredPath } from '../../main/ts/cli/config-path.js';
import { readConfiguredInputs, readInputs } from '../../main/ts/cli/imports.js';
import { resolveSourceLocator } from '../../main/ts/compose/sources.js';

async function fixture(t: TestContext) {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'repometry-config-trust-')));
  t.after(() => rm(parent, { force: true, recursive: true }));
  const root = join(parent, 'project');
  await mkdir(root);
  return { parent, root };
}

function invocation(config?: string, noConfig = false): Invocation {
  return { args: [], text: key => key === 'config' ? config : undefined, flag: key => key === 'no-config' && noConfig,
    many: () => [] };
}

test('review selects gate settings from the merge-base blob and an explicit config still wins', async t => {
  const { root } = await fixture(t);
  const sha = 'a'.repeat(40);
  const file = join(root, 'repometry.config.json');
  await writeFile(file, JSON.stringify({ maxNewIssues: 9 }));
  const blob = t.mock.method(GitBlobReader.prototype, 'read', async () => [
    Buffer.from(JSON.stringify({ maxNewIssues: 2 })),
  ]);
  const defaults = await readReviewConfig(root, invocation(), sha);
  assert.equal(defaults.config.maxNewIssues, 2);
  assert.equal(defaults.fromMergeBase, true);
  assert.deepEqual(blob.mock.calls[0]?.arguments, [ [sha + ':repometry.config.json'] ]);
  const explicit = await readReviewConfig(root, invocation(file), sha);
  assert.equal(explicit.config.maxNewIssues, 9);
  assert.equal(explicit.fromMergeBase, false);
  const skipped = await readReviewConfig(root, invocation(undefined, true), sha);
  assert.equal(skipped.config.maxNewIssues, undefined);
  assert.equal(blob.mock.callCount(), 1);
  blob.mock.mockImplementation(async () => [undefined]);
  const missing = await readReviewConfig(root, invocation(), sha);
  assert.equal(missing.config.maxNewIssues, undefined);
});

test('a default review does not load local plugin files from the working directory', async t => {
  const { root } = await fixture(t);
  t.mock.method(GitBlobReader.prototype, 'read', async () => [
    Buffer.from(JSON.stringify({ plugins: ['./plugin.mjs'] })),
  ]);
  await writeFile(join(root, 'plugin.mjs'), 'throw new Error("Unexpected module import");\n');
  await assert.rejects(readReviewConfig(root, invocation(), 'a'.repeat(40)), /checkout file.*installed plugin or a trusted --config/);
});

test('configured output and import paths stay inside the repository including symlink targets', async t => {
  const { parent, root } = await fixture(t);
  const outside = join(parent, 'coverage.info');
  await writeFile(outside, 'sample');
  await symlink(parent, join(root, 'elsewhere'), 'junction');
  await assert.rejects(configuredPath(root, '../out/summary.json', 'reports'), /Config reports/);
  await assert.rejects(configuredPath(root, 'elsewhere/out/summary.json', 'reports'), /Config reports/);
  await assert.rejects(readConfiguredInputs(root, ['lcov=elsewhere/coverage.info']), /Config imports/);
  await assert.rejects(readConfiguredInputs(root, ['lcov=' + outside]), /Config imports/);
  assert.equal(await configuredPath(root, 'out/summary.json', 'reports'), join(root, 'out', 'summary.json'));
  assert.deepEqual(readInputs(root, ['lcov=' + outside]).lcov, [outside]);
});

test('configured source providers accept project names and custom origins require trusted input', () => {
  assert.equal(parseConfig({ source: 'github:owner/repo' }).source, 'github:owner/repo');
  assert.equal(parseConfig({ source: 'gitlab:team/subgroup/project' }).source, 'gitlab:team/subgroup/project');
  for (const source of ['github:https://forge.invalid/owner/repo', 'gitlab:forge.invalid:team/project']) {
    assert.throws(() => parseConfig({ source }), /Config source.*custom forge origin/);
  }
  assert.match(resolveSourceLocator('github:https://forge.invalid/owner/repo', { env: {}, remotes: [] })!.url,
    /^https:\/\/forge\.invalid\/owner\/repo/);
});

test('the config schema and CLI check component keys, trimmed names and blank source options', () => {
  const check = new Ajv2020().compile(configSchema);
  const name = 'x'.repeat(100);
  const config = { components: [{ name: '  ' + name + '  ', include: ['src/**'] }] };
  assert.ok(check(config), JSON.stringify(check.errors));
  assert.equal(parseConfig(config).components[0]!.name, name);
  for (const value of [
    { source: '  ' },
    { branch: '\t ' },
    { components: [{ ...config.components[0], extra: true }] },
    { components: [{ ...config.components[0], name: ' ' + name + 'x ' }] },
  ]) {
    assert.equal(check(value), false);
    assert.throws(() => parseConfig(value));
  }
});
