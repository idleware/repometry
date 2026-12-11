import { readClaimedFile } from './claimed-source.js';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { FileLimitError, readBoundedFile } from '../files/bounded.js';
import { isAbsolute, join, posix, relative, sep } from 'node:path';
import { comparePaths, isExcludedDirectory, workingSnapshot } from '@repometry/core/internal/model/snapshot.js';
import type { SourceFile, SourceSnapshot } from '@repometry/core/internal/model/snapshot.js';
import type { SupplementalFileSelection } from '@repometry/core/internal/model/source.js';
import { isClaimedText, maxClaimedFileBytes, maxSourceBytes } from '@repometry/core/internal/model/source.js';
import { rootManifestPriority } from '@repometry/core/internal/model/project-metadata.js';
import { isGeneratedSource } from '@repometry/core/internal/profile/exclusions.js';
import { attributesFile, checkGeneratedAttributes, maxAttributesFileBytes } from './generated-attributes.js';
import { gitBytes, gitText, physicalGitRoot } from './git.js';

export function containsPath(parent: string, path: string): boolean {
  const rest = relative(parent, path);
  return rest === '' || (!isAbsolute(rest) && rest !== '..' && !rest.startsWith(`..${sep}`));
}

export interface InventoryObserver {
  candidate(path: string): boolean;
  record(path: string): void;
}

export async function readWorkingTree(directory: string, output: string, excludes: (path: string) => boolean,
  isSource: (path: string) => boolean, claims?: (path: string) => boolean, gitPaths?: readonly string[],
  inventory?: InventoryObserver, claimLimit: (path: string) => number = () => maxClaimedFileBytes,
  supplemental?: SupplementalFileSelection): Promise<SourceSnapshot> {
  const root = await realpath(directory);
  const files: SourceFile[] = [];
  const sources: SourceFile[] = [];
  const supplementalFiles: SourceFile[] = [];
  const unavailableSupplemental = new Set<string>();
  const projectManifests: SourceFile[] = [];
  const generatedExcluded: string[] = [];
  const oversizedClaims: string[] = [];
  const oversizedSources: string[] = [];
  if (containsPath(output, root)) throw new Error('The output directory must be separate from the source root');

  // Overlap bounded file reads without leaving reads in flight after an error.
  const readsPerBatch = 16;
  const pending: (() => Promise<void>)[] = [];
  async function flush(): Promise<void> {
    const results = await Promise.allSettled(pending.splice(0).map(load => load()));
    const failed = results.find(result => result.status === 'rejected');
    if (failed !== undefined) throw failed.reason;
  }

  async function visit(folder: string, prefix: string): Promise<void> {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = prefix + entry.name;
      const absolute = join(folder, entry.name);
      if (supplemental?.recordUnavailable?.(path)) unavailableSupplemental.add(path);
      if (excludes(path)) continue;
      if (entry.isDirectory() && !isExcludedDirectory(entry.name) && absolute !== output) {
        await visit(absolute, `${path}/`);
      } else if (entry.isFile()) {
        pending.push(() => read(path, absolute));
        if (pending.length === readsPerBatch) await flush();
      }
    }
  }

  async function read(path: string, absolute: string, size?: number): Promise<void> {
    inventory?.record(path);
    const extra = supplemental?.matches(path);
    const project = rootManifestPriority(path) !== undefined;
    if (isSource(path)) {
      let bytes: Buffer;
      try {
        bytes = await readBoundedFile(absolute, maxSourceBytes, root);
      } catch (error) {
        if (!(error instanceof FileLimitError)) throw error;
        oversizedSources.push(path);
        return;
      }
      sources.push({ path, bytes });
      return;
    }
    const claimed = claims?.(path);
    if (!claimed && !extra && !project) return;
    const limit = claimed ? claimLimit(path) : maxClaimedFileBytes;
    const { bytes, oversized } = await readClaimedFile(absolute, root, size, limit, claimed === true);
    if (oversized) oversizedClaims.push(path);
    if (bytes === undefined) return;
    const file = { path, bytes };
    if (claimed && isClaimedText(bytes, limit)) files.push(file);
    if (extra) recordSupplemental(file);
    if (project && isClaimedText(bytes)) projectManifests.push(file);
  }

  function recordSupplemental(file: SourceFile): void {
    if (supplemental?.accepts(file)) {
      supplementalFiles.push(file);
      unavailableSupplemental.delete(file.path);
    }
  }

  const directories = new Map<string, Promise<boolean>>([['.', Promise.resolve(true)]]);
  function regularDirectory(path: string): Promise<boolean> {
    let allowed = directories.get(path);
    if (allowed === undefined) {
      allowed = checkDirectory(path);
      directories.set(path, allowed);
    }
    return allowed;
  }

  async function checkDirectory(path: string): Promise<boolean> {
    return !isExcludedDirectory(posix.basename(path)) && !excludes(path) && await regularDirectory(posix.dirname(path))
      && (await statIfPresent(join(root, path)))?.isDirectory() === true;
  }
  if (gitPaths === undefined) {
    await visit(root, '');
  } else {
    const candidate = (path: string) => isSource(path) || claims?.(path) || supplemental?.matches(path)
      || inventory?.candidate(path) || rootManifestPriority(path) !== undefined;
    for (const path of gitPaths) {
      const absolute = join(root, path);
      if (supplemental?.recordUnavailable?.(path)) unavailableSupplemental.add(path);
      if (excludes(path) || !containsPath(root, absolute) || containsPath(output, absolute)) continue;
      if (!candidate(path)) continue;
      pending.push(async () => {
        if (!await regularDirectory(posix.dirname(path))) return;
        const stat = await statIfPresent(absolute);
        if (stat?.isFile()) await read(path, absolute, stat.size);
      });
      if (pending.length === readsPerBatch) await flush();
    }
  }
  await flush();
  const attributeRoot = gitPaths === undefined || (!sources.length && !oversizedSources.length) ? root : await physicalGitRoot(root);
  const prefix = relative(attributeRoot, root).split(sep).join('/');
  const attributePath = (path: string) => posix.join(prefix, path);
  const sourcePaths = [...sources.map(({ path }) => attributePath(path)), ...oversizedSources.map(attributePath)];
  const indexedAttributes = prefix
    ? (await gitText(attributeRoot, ['ls-files', '--cached', '-z', '--', attributesFile, ':(glob)**/' + attributesFile])).split('\0')
    : gitPaths;
  const declared = await checkGeneratedAttributes(await workingAttributes(attributeRoot, sourcePaths, indexedAttributes), sourcePaths);
  for (const path of oversizedSources) if (declared.get(attributePath(path)) === true) generatedExcluded.push(path);
  for (const file of sources) {
    const { path, bytes } = file;
    if (declared.get(attributePath(path)) ?? isGeneratedSource(bytes)) generatedExcluded.push(path);
    else {
      files.push(file);
      if (supplemental?.matches(path)) recordSupplemental(file);
      if (rootManifestPriority(path) !== undefined && isClaimedText(bytes)) projectManifests.push(file);
    }
  }
  projectManifests.sort((left, right) => comparePaths(left.path, right.path));
  const references = supplemental?.references?.(supplementalFiles);
  if (references?.size) {
    const selected = new Set(supplementalFiles.map(({ path }) => path));
    const available = gitPaths && new Set(gitPaths);
    const generated = new Set(generatedExcluded);
    for (const path of references) {
      if (selected.has(path) || excludes(path) || generated.has(path) || available && !available.has(path)) continue;
      const absolute = join(root, path);
      if (!containsPath(root, absolute) || containsPath(output, absolute) || !await regularDirectory(posix.dirname(path))) continue;
      const stat = await statIfPresent(absolute);
      if (!stat?.isFile()) continue;
      const { bytes } = await readClaimedFile(absolute, root, stat.size, maxClaimedFileBytes, false);
      if (bytes && isClaimedText(bytes)) {
        supplementalFiles.push({ path, bytes });
        unavailableSupplemental.delete(path);
      }
    }
  }
  const oversizedMeasured = oversizedSources.filter(path => declared.get(attributePath(path)) !== true);
  return { ...workingSnapshot(files, supplementalFiles, projectManifests, generatedExcluded),
    ...(oversizedMeasured.length ? { oversizedSources: oversizedMeasured.sort(comparePaths) } : {}),
    ...(oversizedClaims.length ? { oversizedClaims: oversizedClaims.sort(comparePaths) } : {}),
    ...(unavailableSupplemental.size ? { unavailableSupplementalFiles: [...unavailableSupplemental].sort(comparePaths) } : {}) };
}

async function statIfPresent(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return undefined;
    throw error;
  }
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
    const absolute = join(root, path);
    const stat = await statIfPresent(absolute);
    let bytes: Buffer | undefined;
    if (stat?.isFile() && stat.size <= maxAttributesFileBytes) {
      bytes = await readBoundedFile(absolute, maxAttributesFileBytes, root);
    } else if ((stat === undefined || stat.isSymbolicLink()) && indexed?.has(path)) {
      // As in the working-tree lookup in Git, an absent or symlinked attributes file falls back to the index.
      const listing = await gitText(root, ['--literal-pathspecs', 'ls-files', '--stage', '-z', '--', path]);
      const oid = /^100(?:644|755) ([0-9a-f]{40}|[0-9a-f]{64}) 0\t/.exec(listing)?.[1];
      if (oid) {
        const size = Number(await gitText(root, ['cat-file', '-s', oid]));
        if (size <= maxAttributesFileBytes) bytes = await gitBytes(root, ['cat-file', 'blob', oid]);
      }
    }
    if (bytes) result.push({ path, bytes });
  }
  return result;
}
