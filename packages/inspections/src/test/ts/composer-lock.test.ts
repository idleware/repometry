import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readLockfile } from '../../main/ts/legal/lock-inventory.js';

async function readComposer(text: string) {
  const [inventory] = await readLockfile({ path: 'composer.lock', bytes: Buffer.from(text) }, text);
  assert.ok(inventory);
  return inventory;
}

test('a Composer lockfile with entries that fail coordinate validation keeps every named entry with its lines', async () => {
  const text = JSON.stringify({
    packages: [
      { name: 'vendor/legacy', version: '1.0.0', license: ['MIT'],
        dist: { type: 'zip', url: 'https://example.com/a.zip', shasum: 'a'.repeat(40) } },
      { name: 'NoVersion', source: { type: 'git' } },
      { name: '  ' },
      'not an entry',
      { name: 'vendor/numeric', version: 2 },
    ],
    'packages-dev': [{ name: 'vendor/dev', version: 'dev-main', dist: { type: 'path' } }],
  }, null, 2);
  const { packages } = await readComposer(text);
  assert.deepEqual(packages.map(({ name, groups, version, license, integrity, source }) =>
    [name, groups, version, license, integrity, source]), [
    ['vendor/legacy', ['packages'], '1.0.0', 'MIT', 'sha1:' + 'a'.repeat(40), 'url'],
    ['NoVersion', ['packages'], undefined, undefined, undefined, 'git'],
    ['vendor/numeric', ['packages'], undefined, undefined, undefined, undefined],
    ['vendor/dev', ['packages-dev'], 'dev-main', undefined, undefined, 'path'],
  ]);
  const rows = text.split('\n');
  for (const { name, line, endLine } of packages) {
    assert.match(rows[line - 1]!, /^ {4}\{$/, name);
    assert.match(rows[endLine - 1]!, /^ {4}\},?$/, name);
    assert.ok(rows.slice(line - 1, endLine).join('\n').includes(JSON.stringify(name)), name);
  }
});

test('a legacy Composer lockfile on one line puts every entry on line 1, and an empty or null dev section is accepted', async () => {
  const noVersion = '{"packages":[{"name":"x/y"}],"packages-dev":null}';
  assert.deepEqual((await readComposer(noVersion)).packages, [{ name: 'x/y', groups: ['packages'], line: 1, endLine: 1 }]);
  assert.deepEqual((await readComposer('{"packages":[{"name":" "}],"packages-dev":[]}')).packages, []);
});

test('a Composer lockfile whose packages are not arrays is rejected with the shape it needs', async () => {
  for (const text of ['[]', '{"packages":{}}', '{"packages":[],"packages-dev":{}}', '{"packages-dev":[]}']) {
    await assert.rejects(readComposer(text), /packages and a packages-dev array/, text);
  }
});
