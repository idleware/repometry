import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readLockfile } from '../../main/ts/plugins/legal/lock-inventory.js';

async function readNpmInventory(text: string) {
  const [inventory] = await readLockfile({ path: 'package-lock.json', bytes: Buffer.from(text) }, text);
  assert.ok(inventory);
  return inventory;
}

test('npm v2 and v3 lockfiles identify installed, nested and scoped dependencies without workspace packages', async () => {
  const packages = {
    '': { name: 'example-project', license: 'UNLICENSED' },
    'packages/app': { name: 'workspace-app', version: '1.0.0', license: 'UNLICENSED' },
    'node_modules/workspace-app': { link: true, resolved: 'packages/app' },
    'node_modules/@scope/dep': { version: '1.1.0', license: 'MIT', devOptional: true },
    'packages/app/node_modules/tool': { name: '@actual/dev-tool', version: '2.0.0', license: { type: 'MIT' }, dev: true, optional: true, peer: true },
    'node_modules/one/node_modules/two': { version: '1.0.0', licenses: [{ type: 'MIT' }, { type: 'ISC' }] },
    'node_modules/one': { version: '1.0.0' },
  };
  for (const lockfileVersion of [2, 3]) {
    const text = JSON.stringify({ lockfileVersion, packages }, null, 2);
    const dependencies = (await readNpmInventory(text)).packages;
    assert.ok(dependencies);
    assert.deepEqual(dependencies.map(({ name, version, license, groups }) => [name, version, license, groups]), [
      ['@scope/dep', '1.1.0', 'MIT', ['devOptional']],
      ['@actual/dev-tool', '2.0.0', 'MIT', ['dev', 'optional', 'peer']],
      ['two', '1.0.0', '(MIT) OR (ISC)', ['prod']],
      ['one', '1.0.0', undefined, ['prod']],
    ]);
    for (const row of dependencies) assert.ok(row.line >= 1 && row.endLine >= row.line);
    assert.match(text.split('\n')[dependencies[1]!.line - 1]!, /packages\/app\/node_modules\/tool/);
  }
});

test('npm distinguishes empty package data, unsupported versions and invalid JSON', async () => {
  assert.deepEqual((await readNpmInventory('{"lockfileVersion":3,"packages":{"":{}}}')).packages, []);
  assert.deepEqual(await readNpmInventory('{"lockfileVersion":99,"packages":{}}'),
    { path: 'package-lock.json', packages: [], unverified: true });
  await assert.rejects(readNpmInventory('[]'), /JSON object/);
  await assert.rejects(readNpmInventory('{"lockfileVersion":3}'), /packages/);
  await assert.rejects(readNpmInventory('{'), /Malformed lockfile/);
});

test('npm resolves hoisted dependencies, nested versions and workspace links in v2 and v3', async () => {
  const packages = {
    '': { dependencies: { app: '*', shared: '^1', workspace: '*' }, devDependencies: { runner: '^1' },
      optionalDependencies: { 'missing-root': '1' }, peerDependencies: { 'missing-root-peer': '1' } },
    'packages/workspace': { name: 'workspace', dependencies: { 'workspace-alias': '*' }, peerDependencies: { peer: '^1' } },
    'node_modules/workspace': { link: true, resolved: './packages/workspace' },
    'node_modules/app': { version: '1.0.0', dependencies: { shared: '^2', hoisted: '^1' },
      optionalDependencies: { missing: '^1' }, peerDependencies: { 'missing-peer': '^1' } },
    'node_modules/app/node_modules/shared': { version: '2.0.0', dependencies: { hoisted: '^1' } },
    'node_modules/shared': { version: '1.0.0' },
    'node_modules/hoisted': { version: '1.0.0', inBundle: true },
    'packages/workspace/node_modules/workspace-alias': { name: 'actual-name', version: '1.0.0' },
    'node_modules/runner': { version: '1.0.0', dev: true },
    'node_modules/peer': { version: '1.0.0', peer: true },
  };
  for (const lockfileVersion of [2, 3]) {
    const result = await readNpmInventory(JSON.stringify({ lockfileVersion, packages }));
    assert.ok(result?.lockfile);
    const { lockfile, facts } = result;
    assert.equal(lockfile.format, 'npm-' + lockfileVersion);
    assert.deepEqual(lockfile.losses, []);
    assert.ok(facts?.includes('direct') && facts.includes('edges'));
    const labels = new Map(result.packages.map(({ id, name, version }) => [id, name + '@' + version]));
    labels.set(lockfile.roots[0], 'project');
    labels.set(lockfile.roots[1], 'workspace');
    assert.equal(lockfile.roots.length, 2);
    assert.deepEqual(lockfile.edges.map(({ from, to }) => [labels.get(from), labels.get(to)]), [
      ['project', 'app@1.0.0'], ['project', 'shared@1.0.0'], ['project', 'workspace'], ['project', 'runner@1.0.0'],
      ['workspace', 'actual-name@1.0.0'], ['workspace', 'peer@1.0.0'],
      ['app@1.0.0', 'shared@2.0.0'], ['app@1.0.0', 'hoisted@1.0.0'], ['shared@2.0.0', 'hoisted@1.0.0'],
    ]);
    assert.deepEqual(result.packages.map(row => [labels.get(row.id), row.direct, row.groups]), [
      ['app@1.0.0', true, ['prod']], ['shared@2.0.0', false, ['prod']], ['shared@1.0.0', true, ['prod']],
      ['hoisted@1.0.0', false, ['prod', 'inBundle']], ['actual-name@1.0.0', true, ['prod']],
      ['runner@1.0.0', true, ['dev']], ['peer@1.0.0', true, ['peer']],
    ]);
  }
});

test('npm signals an incomplete graph when a required installation is unavailable', async () => {
  const result = await readNpmInventory(JSON.stringify({ lockfileVersion: 3, packages: {
    '': { dependencies: { missing: '1' } }, 'node_modules/present': { version: '1' }
  } }));
  assert.deepEqual(result?.lockfile?.losses, ['edges']);
  assert.deepEqual(result?.lockfile?.edges, []);
  assert.equal(result?.packages[0]?.direct, false);
});
