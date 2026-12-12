import { lstat, realpath } from 'node:fs/promises';
import { withRegularFile } from '../files/bounded.js';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { isExcludedDirectory } from '@repometry/core/internal/model/snapshot.js';
import { binaryProbeBytes } from '@repometry/core/internal/model/source.js';
import { foreignCodeInventory, hasVendorLicenseBanner, vendorBannerCandidate, withLicensedHeaders } from './foreign-code.js';
import { gitRoot, gitWorkingTreePaths, readGitCommit, readGitCommitId } from './git.js';
import { containsPath, readWorkingTree } from './local.js';
import type { GitSelection } from './git.js';
import type { InventoryObserver } from './local.js';

export interface SourceSelection {
  readonly directory: string;
  readonly output: string;
  readonly source: { readonly workingTree: true } | { readonly revision: string } | { readonly commitId: string };
}

export async function readInspectionSource(request: SourceSelection, selection: GitSelection, inventory?: InventoryObserver) {
  const { excludes, isSource, claims, claimLimit, supplemental, foreignCode } = selection;
  const root = await realpath('workingTree' in request.source ? request.directory : await gitRoot(request.directory));
  const output = await physicalPath(resolve(request.output));
  if (containsPath(output, root) || output.split(sep).includes('.git')) {
    throw new Error('Choose a dedicated report directory outside Git metadata');
  }
  const { source } = request;
  const snapshot = 'workingTree' in source
    ? await readWorkingTree(root, output, { excludes, isSource, claims, claimLimit, supplemental, gitPaths: await gitWorkingTreePaths(root), inventory })
    : await ('commitId' in source ? readGitCommitId(root, source.commitId, selection) : readGitCommit(root, source.revision, selection));
  if (inventory && snapshot.subject.kind === 'commit') {
    for (const { path } of snapshot.inventory ?? []) inventory.record(path);
  }
  const working = snapshot.subject.kind === 'working-tree';
  const notices = working && foreignCode && foreignCodeInventory(await gitWorkingTreePaths(root, true) ?? [],
    path => !path.split('/').slice(0, -1).some(isExcludedDirectory) && !containsPath(output, resolve(root, path)) && foreignCode(path));
  const excludedOutput = working && containsPath(root, output) ? relative(root, output).split(sep).join('/') : null;
  const foreign = notices ? withLicensedHeaders(notices, await readVendorHeaders(root, notices.vendored)) : undefined;
  return { root, snapshot: foreign ? { ...snapshot, foreignCode: foreign } : snapshot, excludedOutput, output };
}

async function physicalPath(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    const parent = dirname(path);
    if (parent === path) throw error;
    return join(await physicalPath(parent), basename(path));
  }
}

async function readVendorHeaders(root: string, paths: readonly string[]): Promise<string[]> {
  const licensed: string[] = [];
  for (const path of paths.filter(vendorBannerCandidate)) {
    const absolute = join(root, path);
    try {
      if (!containsPath(root, absolute) || await realpath(absolute) !== absolute || !(await lstat(absolute)).isFile()) continue;
      const hasBanner = await withRegularFile(absolute, root, async file => {
        const bytes = Buffer.alloc(binaryProbeBytes);
        const { bytesRead } = await file.read(bytes);
        return hasVendorLicenseBanner(bytes.subarray(0, bytesRead));
      });
      if (hasBanner) licensed.push(path);
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR'))) throw error;
    }
  }
  return licensed;
}
