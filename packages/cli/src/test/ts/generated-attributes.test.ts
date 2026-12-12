import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkGeneratedAttributes, GeneratedAttributes } from '../../main/ts/api/git/generated-attributes.js';
import { maxSourceBytes } from '@repometry/core/internal/model/source.js';
import { gitWorkingTreePaths } from '../../main/ts/api/git/git.js';
import { readWorkingTree } from '../../main/ts/api/git/local.js';

const file = (path: string, value: string) => ({ path, bytes: Buffer.from(value) });

test('Git resolves repository attributes including macros, negation, nested overrides and NUL-delimited paths', async () => {
  const paths = ['plain.js', 'src/included.js', 'src/by content.js', 'src/index.js', 'src/nested/retained.js',
    'dir/leaf.js', 'tree/leaf.js', 'sp ace\nline.js', 'Folder/file.js', 'folder/file.js'];
  const files = [file('.gitattributes', [
    '[attr]built linguist-generated',
    '*.js linguist-generated=true',
    'dir/ -linguist-generated',
    'tree/** -linguist-generated',
    '"sp ace\\nline.js" linguist-generated=false',
  ].join('\n')), file('src/.gitattributes', [
    '*.js -linguist-generated',
    'index.js built',
    'included.js linguist-generated=false',
    '"by content.js" !linguist-generated',
  ].join('\n')), file('Folder/.gitattributes', '*.js linguist-generated\n'),
  file('folder/.gitattributes', '*.js -linguist-generated\n')];
  const check = await checkGeneratedAttributes(files, paths);
  assert.deepEqual(paths.map(path => check.get(path)), [true, false, undefined, true, false, true, false, false, true, false]);
  const history = new GeneratedAttributes();
  assert.equal((await history.resolve('before', () => ['plain.js'], () => files))?.get('plain.js'), true);
  const stable = await history.resolve('before', () => ['plain.js', 'src/included.js'], () => files);
  assert.equal(stable?.get('src/included.js'), false);
  assert.equal(await history.resolve('after', () => ['plain.js'], () => []), undefined);
});

test('working source honours repository declarations and falls back to the index without consulting local attributes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'repometry-working-attributes-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const git = (args: string[]) => execFileSync('git', args, { cwd: root });
  git(['init', '--quiet', '--template=']);
  await mkdir(join(root, 'src'));
  await mkdir(join(root, '.git', 'info'), { recursive: true });
  await writeFile(join(root, '.git', 'info', 'attributes'), '*.js -linguist-generated\n');
  await writeFile(join(root, '.gitattributes'), 'src/checked.js linguist-generated\n');
  git(['add', '.gitattributes']);
  await rm(join(root, '.gitattributes'));
  await writeFile(join(root, 'src', '.gitattributes'), 'keep.js linguist-generated=false\nchoose.js -linguist-generated\nlarge.js linguist-generated\n');
  await writeFile(join(root, 'src', 'keep.js'), 'x'.repeat(2048));
  await writeFile(join(root, 'src', 'choose.js'), '// @generated\nconst x = 1;\n');
  await writeFile(join(root, 'src', 'marker.js'), '// @generated\nconst x = 2;\n');
  await writeFile(join(root, 'src', 'checked.js'), 'export const x = 2;\n');
  const large = join(root, 'src', 'large.js');
  await writeFile(large, '');
  await truncate(large, maxSourceBytes + 1);
  await mkdir(join(root, 'src', 'link'));
  await writeFile(join(root, 'src', 'link', 'file.js'), 'export const y = 2;\n');
  await writeFile(join(root, 'different-attributes'), '*.js linguist-generated\n');
  await symlink('../../different-attributes', join(root, 'src', 'link', '.gitattributes'));
  const output = join(root, '.repometry');
  const snapshot = await readWorkingTree(root, output, {
    excludes: path => path.endsWith('.gitattributes'), isSource: path => path.endsWith('.js'), gitPaths: await gitWorkingTreePaths(root),
  });
  assert.deepEqual(snapshot.generatedExcluded, ['src/checked.js', 'src/large.js', 'src/marker.js']);
  assert.deepEqual(snapshot.files.map(item => item.path), ['src/choose.js', 'src/keep.js', 'src/link/file.js']);
  await symlink('different-attributes', join(root, '.gitattributes'));
  const narrow = join(root, 'src');
  const selection = { excludes: () => false, isSource: (path: string) => path.endsWith('.js') };
  const fromSubdirectory = await readWorkingTree(narrow, output, { ...selection, gitPaths: await gitWorkingTreePaths(narrow) });
  assert.deepEqual(fromSubdirectory.generatedExcluded, ['checked.js', 'large.js', 'marker.js']);
  assert.equal(fromSubdirectory.oversizedSources, undefined);
  await rm(join(root, 'src', 'marker.js'));
  const withoutMarker = await readWorkingTree(narrow, output, { ...selection, gitPaths: await gitWorkingTreePaths(narrow) });
  assert.notDeepEqual(fromSubdirectory.subject, withoutMarker.subject);
});
