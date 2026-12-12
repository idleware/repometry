import { readClaimedFile } from './claimed-source.js';
import { realpath } from 'node:fs/promises';
import { FileLimitError, readBoundedFile } from '../files/bounded.js';
import { join, posix } from 'node:path';
import { comparePaths, workingSnapshot } from '@repometry/core/internal/model/snapshot.js';
import type { SourceFile, SourceSnapshot } from '@repometry/core/internal/model/snapshot.js';
import type { SupplementalFileSelection } from '@repometry/core/internal/model/source.js';
import { isClaimedText, maxClaimedFileBytes, maxSourceBytes } from '@repometry/core/internal/model/source.js';
import { rootManifestPriority } from '@repometry/core/internal/model/project-metadata.js';
import { isGeneratedSource } from '@repometry/core/internal/profile/exclusions.js';
import { workingGenerated } from './working-attributes.js';
import { containsPath, regularDirectories, statIfPresent, visitWorkingFiles } from './working-tree-files.js';
import type { WorkingTreePaths } from './working-tree-files.js';

export { containsPath } from './working-tree-files.js';

export interface InventoryObserver {
  candidate(path: string): boolean;
  record(path: string): void;
}

interface WorkingTreeSelection extends WorkingTreePaths {
  readonly isSource: (path: string) => boolean;
  readonly claims?: (path: string) => boolean;
  readonly inventory?: InventoryObserver;
  readonly claimLimit?: (path: string) => number;
  readonly supplemental?: SupplementalFileSelection;
}

export async function readWorkingTree(directory: string, output: string, selection: WorkingTreeSelection): Promise<SourceSnapshot> {
  const { excludes, isSource, claims, gitPaths, inventory, claimLimit = () => maxClaimedFileBytes, supplemental } = selection;
  const root = await realpath(directory);
  if (containsPath(output, root)) throw new Error('The output directory must be separate from the source root');
  const files: SourceFile[] = [];
  const sources: SourceFile[] = [];
  const supplementalFiles: SourceFile[] = [];
  const unavailableSupplemental = new Set<string>();
  const projectManifests: SourceFile[] = [];
  const generatedExcluded: string[] = [];
  const oversizedClaims: string[] = [];
  const oversizedSources: string[] = [];
  const regularDirectory = regularDirectories(root, excludes);

  await visitWorkingFiles(root, output, selection, regularDirectory, {
    candidate: path => isSource(path) || claims?.(path) || supplemental?.matches(path)
      || inventory?.candidate(path) || rootManifestPriority(path) !== undefined,
    listed(path) {
      if (supplemental?.recordUnavailable?.(path)) unavailableSupplemental.add(path);
    },
    read,
  });
  const declared = await workingGenerated(root, sources, oversizedSources, gitPaths);
  const oversizedMeasured: string[] = [];
  for (const path of oversizedSources) (declared(path) === true ? generatedExcluded : oversizedMeasured).push(path);
  for (const file of sources) recordSource(file, declared(file.path));
  projectManifests.sort((left, right) => comparePaths(left.path, right.path));
  await readReferences(supplemental?.references?.(supplementalFiles));

  return { ...workingSnapshot(files, supplementalFiles, projectManifests, generatedExcluded),
    ...(oversizedMeasured.length ? { oversizedSources: oversizedMeasured.sort(comparePaths) } : {}),
    ...(oversizedClaims.length ? { oversizedClaims: oversizedClaims.sort(comparePaths) } : {}),
    ...(unavailableSupplemental.size ? { unavailableSupplementalFiles: [...unavailableSupplemental].sort(comparePaths) } : {}) };

  async function read(path: string, absolute: string, size?: number): Promise<void> {
    inventory?.record(path);
    const extra = supplemental?.matches(path);
    const project = rootManifestPriority(path) !== undefined;
    if (isSource(path)) {
      try {
        sources.push({ path, bytes: await readBoundedFile(absolute, maxSourceBytes, root) });
      } catch (error) {
        if (!(error instanceof FileLimitError)) throw error;
        oversizedSources.push(path);
      }
      return;
    }
    const claimed = claims?.(path);
    if (claimed || extra || project) return readOther(path, absolute, size, { claimed, extra, project });
  }

  async function readOther(path: string, absolute: string, size: number | undefined, selection: {
    readonly claimed: boolean | undefined; readonly extra: boolean | undefined; readonly project: boolean;
  }): Promise<void> {
    const { claimed, extra, project } = selection;
    const limit = claimed ? claimLimit(path) : maxClaimedFileBytes;
    const { bytes, oversized } = await readClaimedFile(absolute, root, size, limit, claimed === true);
    if (oversized) oversizedClaims.push(path);
    if (bytes === undefined) return;
    const file = { path, bytes };
    if (claimed && isClaimedText(bytes, limit)) files.push(file);
    if (extra) recordSupplemental(file);
    if (project && isClaimedText(bytes)) projectManifests.push(file);
  }

  function recordSource(file: SourceFile, declared: boolean | undefined): void {
    const { path, bytes } = file;
    if (declared ?? isGeneratedSource(bytes)) {
      generatedExcluded.push(path);
      return;
    }
    files.push(file);
    if (supplemental?.matches(path)) recordSupplemental(file);
    if (rootManifestPriority(path) !== undefined && isClaimedText(bytes)) projectManifests.push(file);
  }

  function recordSupplemental(file: SourceFile): void {
    if (supplemental?.accepts(file)) {
      supplementalFiles.push(file);
      unavailableSupplemental.delete(file.path);
    }
  }

  async function readReferences(references: ReadonlySet<string> | undefined): Promise<void> {
    if (!references?.size) return;
    const selected = new Set(supplementalFiles.map(({ path }) => path));
    const available = gitPaths && new Set(gitPaths);
    const generated = new Set(generatedExcluded);
    for (const path of references) {
      if (selected.has(path) || excludes(path) || generated.has(path) || available?.has(path) === false) continue;
      const file = await readReference(path);
      if (file) {
        supplementalFiles.push(file);
        unavailableSupplemental.delete(path);
      }
    }
  }

  async function readReference(path: string): Promise<SourceFile | undefined> {
    const absolute = join(root, path);
    if (!containsPath(root, absolute) || containsPath(output, absolute) || !await regularDirectory(posix.dirname(path))) return undefined;
    const stat = await statIfPresent(absolute);
    if (!stat?.isFile()) return undefined;
    const { bytes } = await readClaimedFile(absolute, root, stat.size, maxClaimedFileBytes, false);
    return bytes && isClaimedText(bytes) ? { path, bytes } : undefined;
  }
}
