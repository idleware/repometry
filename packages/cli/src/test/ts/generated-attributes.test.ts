import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { checkGeneratedAttributes, GeneratedAttributes } from '../../main/ts/api/git/generated-attributes.js';
import { maxClaimedFileBytes, maxSourceBytes } from '@repometry/core/internal/model/source.js';
import { gitWorkingTreePaths, readGitCommit } from '../../main/ts/api/git/git.js';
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

async function committed(t: TestContext, files: Readonly<Record<string, string | Buffer>>) {
  const root = await mkdtemp(join(tmpdir(), 'repometry-commit-attributes-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const git = (args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: root });
  git(['init', '--quiet', '-b', 'main']);
  for (const [name, content] of Object.entries(files)) await writeFile(join(root, name), content);
  git(['add', '-A']);
  git(['commit', '--quiet', '-m', 'files']);
  return root;
}

test('a commit snapshot drops files its attributes or its content mark as generated, and keeps those marked otherwise', async t => {
  const root = await committed(t, {
    '.gitattributes': 'declared.js linguist-generated\nkept.js linguist-generated=false\nbig.js linguist-generated\n',
    'declared.js': 'export const a = 1;\n', 'kept.js': '// @generated\nexport const b = 2;\n',
    'marked.js': '// @generated\nexport const c = 3;\n', 'plain.js': 'export const d = 4;\n',
    'big.js': Buffer.alloc(maxSourceBytes + 1),
  });
  const snapshot = await readGitCommit(root, 'HEAD', { excludes: path => path === '.gitattributes', isSource: path => path.endsWith('.js') });
  assert.deepEqual(snapshot.generatedExcluded, ['big.js', 'declared.js', 'marked.js']);
  assert.deepEqual(snapshot.files.map(item => item.path), ['kept.js', 'plain.js']);
  assert.deepEqual(snapshot.inventory?.map(item => item.path), ['kept.js', 'plain.js']);
  assert.equal(snapshot.oversizedSources, undefined);
});

test('a commit snapshot adds the supplemental files a configuration refers to, once, when they are text of an allowed size', async t => {
  const root = await committed(t, {
    'config.json': '{}', 'extra.txt': 'extra\n', 'binary.dat': Buffer.from([0x61, 0, 0x62]),
    'huge.txt': Buffer.alloc(maxClaimedFileBytes + 1, 0x61),
  });
  const supplemental = {
    matches: (path: string) => path === 'config.json', accepts: () => true,
    references: () => new Set(['config.json', 'extra.txt', 'binary.dat', 'huge.txt', 'absent.txt']),
  };
  const snapshot = await readGitCommit(root, 'HEAD', { excludes: () => false, isSource: () => false, supplemental });
  assert.deepEqual(snapshot.supplementalFiles?.map(item => `${item.path}:${item.bytes.toString()}`), ['config.json:{}', 'extra.txt:extra\n']);
});
