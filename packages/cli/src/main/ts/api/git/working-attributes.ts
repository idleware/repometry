import { join, posix, relative, sep } from 'node:path';
import { readBoundedFile } from '../files/bounded.js';
import { attributesFile, checkGeneratedAttributes, maxAttributesFileBytes } from './generated-attributes.js';
import { gitBytes, gitText, physicalGitRoot } from './git-process.js';
import { statIfPresent } from './working-tree-files.js';

export async function workingGenerated(root: string, sources: readonly { readonly path: string }[], oversized: readonly string[],
  gitPaths: readonly string[] | undefined): Promise<(path: string) => boolean | undefined> {
  const attributeRoot = gitPaths === undefined || sources.length + oversized.length === 0 ? root : await physicalGitRoot(root);
  const prefix = relative(attributeRoot, root).split(sep).join('/');
  const attributePath = (path: string) => posix.join(prefix, path);
  const sourcePaths = sources.map(({ path }) => attributePath(path));
  for (const path of oversized) sourcePaths.push(attributePath(path));
  const indexedAttributes = prefix
    ? (await gitText(attributeRoot, ['ls-files', '--cached', '-z', '--', attributesFile, ':(glob)**/' + attributesFile])).split('\0')
    : gitPaths;
  const declared = await checkGeneratedAttributes(await workingAttributes(attributeRoot, sourcePaths, indexedAttributes), sourcePaths);
  if (declared.size === 0) return () => undefined;
  return path => declared.get(attributePath(path));
}

async function workingAttributes(root: string, paths: readonly string[], gitPaths: readonly string[] | undefined):
  Promise<{ path: string; bytes: Buffer }[]> {
  const directories = new Set<string>();
  for (const path of paths) {
    for (let folder = posix.dirname(path); !directories.has(folder); folder = posix.dirname(folder)) directories.add(folder);
  }
  const indexed = gitPaths && new Set(gitPaths.filter(path => posix.basename(path) === attributesFile));
  const result: { path: string; bytes: Buffer }[] = [];
  for (const directory of directories) {
    const path = posix.join(directory, attributesFile);
    const bytes = await readWorkingAttribute(root, path, indexed);
    if (bytes) result.push({ path, bytes });
  }
  return result;
}

async function readWorkingAttribute(root: string, path: string, indexed: ReadonlySet<string> | undefined): Promise<Buffer | undefined> {
  const absolute = join(root, path);
  const stat = await statIfPresent(absolute);
  if (stat?.isFile() && stat.size <= maxAttributesFileBytes) return readBoundedFile(absolute, maxAttributesFileBytes, root);
  // Git looks in the index when the working-tree entry is missing or is a symlink.
  if ((stat === undefined || stat.isSymbolicLink()) && indexed?.has(path)) return readIndexedAttribute(root, path);
  return undefined;
}

async function readIndexedAttribute(root: string, path: string): Promise<Buffer | undefined> {
  const listing = await gitText(root, ['--literal-pathspecs', 'ls-files', '--stage', '-z', '--', path]);
  const oid = /^100(?:644|755) ([0-9a-f]{40}|[0-9a-f]{64}) 0\t/.exec(listing)?.[1];
  if (!oid) return undefined;
  const size = Number(await gitText(root, ['cat-file', '-s', oid]));
  return size <= maxAttributesFileBytes ? gitBytes(root, ['cat-file', 'blob', oid]) : undefined;
}
