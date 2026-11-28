import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readNpmLock } from '../../main/ts/plugins/legal/npm-lock.js';

test('npm v2 and v3 lockfiles identify installed, nested and scoped dependencies without workspace packages', () => {
  const packages = {
    '': { name: 'example-project', license: 'UNLICENSED' },
    'packages/app': { name: 'workspace-app', version: '1.0.0', license: 'UNLICENSED' },
    'node_modules/workspace-app': { link: true, resolved: 'packages/app' },
    'node_modules/@scope/dep': { version: '1.1.0', license: 'MIT', devOptional: true },
    'packages/app/node_modules/tool': { name: '@actual/dev-tool', version: '2.0.0', license: { type: 'MIT' }, dev: true },
    'node_modules/one/node_modules/two': { version: '1.0.0', licenses: [{ type: 'MIT' }, { type: 'ISC' }] },
    'node_modules/one': { version: '1.0.0' },
  };
  for (const lockfileVersion of [2, 3]) {
    const text = JSON.stringify({ lockfileVersion, packages }, null, 2);
    const dependencies = readNpmLock(text);
    assert.ok(dependencies);
    assert.deepEqual(dependencies.map(({ name, version, license, dev }) => [name, version, license, dev]), [
      ['@scope/dep', '1.1.0', 'MIT', false],
      ['@actual/dev-tool', '2.0.0', 'MIT', true],
      ['two', '1.0.0', '(MIT) OR (ISC)', false],
      ['one', '1.0.0', undefined, false],
    ]);
    for (const row of dependencies) assert.ok(row.line >= 1 && row.endLine >= row.line);
    assert.match(text.split('\n')[dependencies[1]!.line - 1]!, /packages\/app\/node_modules\/tool/);
  }
});

test('npm distinguishes empty package data, unsupported versions and invalid JSON', () => {
  assert.deepEqual(readNpmLock('{"lockfileVersion":3,"packages":{"":{}}}'), []);
  assert.equal(readNpmLock('{"lockfileVersion":1,"dependencies":{"dep":{"version":"1"}}}'), undefined);
  assert.equal(readNpmLock('{"lockfileVersion":99,"packages":{}}'), undefined);
  assert.throws(() => readNpmLock('[]'), /JSON object/);
  assert.throws(() => readNpmLock('{"lockfileVersion":3}'), /packages/);
  assert.throws(() => readNpmLock('{'));
});
