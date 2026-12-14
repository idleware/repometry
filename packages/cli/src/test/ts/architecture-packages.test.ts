import assert from 'node:assert/strict';
import { test } from 'node:test';
import { builtInPlugins } from '../../main/ts/compose/built-ins.js';
import { assertEngineOwner, dependencyFields, packageOf, packages, readSource, sourceFiles } from './helpers/architecture-packages.js';

test('the CLI has no built-in language and leaves every language package to distributions', () => {
  const cli = packages.find(entry => entry.name === '@repometry/cli')!;
  assert.deepEqual(cli.dependencies.filter(name => /^@repometry\/(?:tree-sitter|language-)|^@babel\//.test(name)), []);
  assert.deepEqual(builtInPlugins.filter(plugin => plugin.kinds.includes('language')).map(plugin => plugin.id), []);
});

test('the CLI resolves official distribution packages only through its bin resolver', () => {
  const cli = packages.find(entry => entry.name === '@repometry/cli')!;
  const officialEntry = /@repometry\/all|repometry\/internal\/distribution/;
  for (const field of dependencyFields) {
    assert.ok(!Object.keys(cli.manifest[field] ?? {}).some(name => name === 'repometry' || name === '@repometry/all'));
  }
  const consumers = sourceFiles.filter(file => packageOf(file) === cli && officialEntry.test(readSource(file)));
  assert.deepEqual(consumers, ['cli/distribution.ts']);
});

test('language engines are declared only by their owning packages', () => {
  for (const owner of packages) {
    for (const field of dependencyFields) {
      for (const [name, version] of Object.entries(owner.manifest[field] ?? {})) {
        assertEngineOwner(owner, name, `${owner.name} ${field}`);
        if (version.startsWith('npm:')) assertEngineOwner(owner, version.slice(4), `${owner.name} ${field} alias ${name}`);
      }
    }
  }
});
