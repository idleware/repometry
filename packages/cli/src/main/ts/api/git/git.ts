import { spawn } from 'node:child_process';
import { comparePaths, isExcludedDirectory, utf8 } from '@repometry/core/internal/model/snapshot.js';
import type { SourceSnapshot } from '@repometry/core/internal/model/snapshot.js';
import { binaryProbeBytes, isClaimedText, maxClaimedFileBytes, maxSourceBytes } from '@repometry/core/internal/model/source.js';
import type { SupplementalFileSelection } from '@repometry/core/internal/model/source.js';
import { rootManifestPriority } from '@repometry/core/internal/model/project-metadata.js';
import { gitExecutable } from './git-executable.js';
import { GitBlobHistory } from './blob-history.js';
import { isAttributesFile, maxAttributesFileBytes } from './generated-attributes.js';
import { foreignCodeInventory, hasVendorLicenseBanner, vendorBannerCandidate, withLicensedHeaders } from './foreign-code.js';
import type { BlobRequest } from './blob-history.js';
import { git, gitEnvironment, maxBuffer, oidPattern } from './git-process.js';
import { resolveGitCommit } from './git-log.js';
import { readBlobs } from './git-blob-reader.js';

export { gitBytes, gitRoot, gitText, gitUtf8, physicalGitRoot } from './git-process.js';
export { firstParentRange, readGitLog, resolveGitCommit } from './git-log.js';
export { GitBlobReader } from './git-blob-reader.js';

export async function gitWorkingTreePaths(directory: string, trackedRegular = false): Promise<readonly string[] | undefined> {
  try {
    const selection = trackedRegular ? ['--stage'] : ['--others', '--exclude-standard'];
    const { stdout } = await git(gitExecutable(), ['--no-replace-objects', 'ls-files', '--cached', ...selection, '-z', '--', '.'],
      { cwd: directory, env: { ...gitEnvironment(), LC_ALL: 'C' }, encoding: 'buffer', maxBuffer });
    const listing = utf8(stdout);
    return trackedRegular ? trackedRegularPaths(listing) : [...new Set(listing.split('\0').filter(Boolean))];
  } catch (error) {
    if (error instanceof Error && ('code' in error && error.code === 'ENOENT'
      || 'stderr' in error && /fatal: not a git repository\b/.test(String(error.stderr)))) return undefined;
    throw error;
  }
}

export function trackedRegularPaths(listing: string): string[] {
  const stagedFile = /^100(?:644|755) [a-f0-9]{40}(?:[a-f0-9]{24})? 0\t/;
  return listing.split('\0').flatMap(record => {
    const header = stagedFile.exec(record);
    return header === null ? [] : [record.slice(header[0].length)];
  });
}

interface GitFile { readonly path: string; readonly oid: string; readonly size?: number; readonly symlink?: true }

export async function gitTreeFiles(directory: string, commit: string, prefix?: string, includeSize = false,
  trackSymlink?: (path: string) => boolean, objectType?: 'commit'): Promise<readonly GitFile[]> {
  if (!oidPattern.test(commit)) throw new Error('A full commit object ID is required');
  const args = ['--no-replace-objects', '--literal-pathspecs', 'ls-tree', '-r', '-z', '--full-tree'];
  if (includeSize) args.push('--long');
  args.push(objectType === undefined ? commit : `${commit}^{${objectType}}`);
  if (prefix !== undefined) args.push('--', prefix);
  const tree = await git(gitExecutable(), args, { cwd: directory, env: gitEnvironment(), encoding: 'buffer', maxBuffer });
  const entries: GitFile[] = [];
  for (const entry of utf8(tree.stdout).split('\0')) {
    if (!entry) continue;
    const file = parseTreeEntry(entry, trackSymlink);
    if (file) entries.push(file);
  }
  return entries;
}

function parseTreeEntry(entry: string, trackSymlink: ((path: string) => boolean) | undefined): GitFile | undefined {
  const tab = entry.indexOf('\t');
  const header = entry.slice(0, tab);
  const match = /^100(?:644|755) blob ([a-f0-9]+)(?: +([0-9]+|-))?$/.exec(header);
  const path = entry.slice(tab + 1);
  const link = !match && trackSymlink?.(path) ? /^120000 blob ([a-f0-9]+)(?: +(?:[0-9]+|-))?$/.exec(header) : null;
  const oid = match?.[1] ?? link?.[1];
  if (!oid || !oidPattern.test(oid)) return undefined;
  const size = Number(match?.[2]);
  return { path, oid, ...(Number.isSafeInteger(size) ? { size } : {}), ...(link ? { symlink: true } : {}) };
}

export interface GitSelection {
  readonly excludes: (path: string) => boolean;
  readonly isSource: (path: string) => boolean;
  readonly claims?: (path: string) => boolean;
  readonly claimLimit?: (path: string) => number;
  readonly supplemental?: SupplementalFileSelection;
  readonly foreignCode?: (path: string) => boolean;
  readonly history?: GitBlobHistory;
}

export async function readGitCommit(directory: string, revision: string, selection: GitSelection): Promise<SourceSnapshot> {
  return readGitCommitId(directory, await resolveGitCommit(directory, revision), selection);
}

function partitionGitFiles(tracked: readonly GitFile[], isSource: GitSelection['isSource'], claims: GitSelection['claims'],
  claimLimit: NonNullable<GitSelection['claimLimit']>) {
  const oversizedSources: string[] = [];
  const entries: GitFile[] = [];
  const requested: GitFile[] = [];
  const large: GitFile[] = [];
  for (const file of tracked) {
    if (isSource(file.path)) {
      if ((file.size ?? 0) > maxSourceBytes) oversizedSources.push(file.path);
      else entries.push(file);
      continue;
    }
    if (!claims?.(file.path)) continue;
    if (file.size !== undefined && file.size > claimLimit(file.path)) large.push(file);
    else requested.push(file);
  }
  return { oversizedSources, entries, requested, large };
}

/** Read a canonical commit ID already obtained from Git, such as a revision returned by rev-list. */
export async function readGitCommitId(directory: string, id: string,
  { excludes, isSource, claims, claimLimit = () => maxClaimedFileBytes, history, supplemental, foreignCode }: GitSelection): Promise<SourceSnapshot> {
  const listed = (await gitTreeFiles(directory, id, undefined, true, supplemental?.recordUnavailable, 'commit')).filter(({ path }) =>
    !path.split('/').slice(0, -1).some(isExcludedDirectory));
  const tree = listed.filter(({ symlink }) => !symlink);
  const tracked = tree.filter(({ path }) => !excludes(path));
  const notices = foreignCode && foreignCodeInventory(tree.map(({ path }) => path), foreignCode);
  const vendorBanners = new Set((notices ? notices.vendored : []).filter(vendorBannerCandidate));
  const vendorBannerEntries = tree.filter(({ path }) => vendorBanners.has(path));
  const { oversizedSources, entries, requested, large } = partitionGitFiles(tracked, isSource, claims, claimLimit);
  const binary = new Set<string>();
  for (const { path, oid } of large) {
    const probe = () => isBinaryBlob(directory, oid);
    if (await (history ? history.isBinary(oid, probe) : probe())) binary.add(path);
  }
  const oversized = new Set(large.filter(({ path }) => !binary.has(path)).map(({ path }) => path));
  const skipped = new Set([...oversizedSources, ...large.map(({ path }) => path)]);
  const supplementalEntries = supplemental
    ? tracked.filter(({ path, size }) => (size ?? 0) <= maxClaimedFileBytes && supplemental.matches(path)) : [];
  const manifestEntries = tracked.filter(({ path, size }) =>
    !skipped.has(path) && (size ?? 0) <= maxClaimedFileBytes && rootManifestPriority(path) !== undefined);
  // Vendor files excluded from source metrics can still supply headers for the notices inspection.
  const retained = [...tracked.filter(({ path }) => !skipped.has(path)), ...vendorBannerEntries];
  const attributes = tree.filter(({ path, size }) => isAttributesFile(path) && (size ?? 0) <= maxAttributesFileBytes);
  const blobHistory = history ?? new GitBlobHistory();
  const blobs = await blobHistory.read(
    blobRequests([...retained, ...attributes], entries, [...requested, ...supplementalEntries, ...manifestEntries, ...attributes], vendorBanners),
    ids => readBlobs(directory, ids));
  const declared = attributes.length === 0 ? undefined : await blobHistory.generatedAttributes.resolve(
    JSON.stringify(attributes.map(({ path, oid }) => [path, oid])), () => [...entries.map(({ path }) => path), ...oversizedSources],
    () => attributes.flatMap(({ path, oid }) => {
      const bytes = blobs.get(oid)?.bytes;
      return bytes === undefined ? [] : [{ path, bytes }];
    }));
  const generated = new Set(oversizedSources.filter(path => declared?.get(path) === true));
  const files = entries.flatMap(({ path, oid }) => {
    const bytes = blobs.get(oid)?.bytes;
    if (!bytes) throw new Error(`Git blob unavailable: ${oid}`);
    if (!(declared?.get(path) ?? blobHistory.isGenerated(oid, bytes))) return [{ path, bytes: snapshotBytes(path, bytes, history) }];
    generated.add(path);
    return [];
  });
  for (const { path, oid } of requested) {
    const bytes = blobs.get(oid)?.bytes;
    if (bytes && isClaimedText(bytes, claimLimit(path))) files.push({ path, bytes: snapshotBytes(path, bytes, history) });
  }
  files.sort((left, right) => comparePaths(left.path, right.path));
  const inventory = tracked.filter(({ path }) => !generated.has(path)).map(({ path, oid, size }) => ({ path, lines: blobs.get(oid)?.lines ?? null, ...(size === undefined ? {} : { bytes: size }) }));
  const blobIds = new Map(tracked.map(({ path, oid }) => [path, oid]));
  const supplementalFiles = supplementalEntries.flatMap(({ path, oid }) => {
    const bytes = blobs.get(oid)?.bytes;
    return bytes && !generated.has(path) && supplemental?.accepts({ path, bytes })
      ? [{ path, bytes: snapshotBytes(path, bytes, history) }] : [];
  });
  const references = supplemental?.references?.(supplementalFiles);
  if (references?.size) {
    const selected = new Set(supplementalFiles.map(({ path }) => path));
    const extra = tracked.filter(({ path, size }) => references.has(path) && !selected.has(path) && !generated.has(path)
      && (size ?? 0) <= maxClaimedFileBytes);
    const explicit = await new GitBlobHistory().read(blobRequests(extra, [], extra), ids => readBlobs(directory, ids));
    for (const { path, oid } of extra) {
      const bytes = explicit.get(oid)?.bytes;
      if (bytes && isClaimedText(bytes)) supplementalFiles.push({ path, bytes });
    }
    supplementalFiles.sort((left, right) => comparePaths(left.path, right.path));
  }
  const availableSupplemental = new Set(supplementalFiles.map(({ path }) => path));
  const unavailableSupplementalFiles = supplemental?.recordUnavailable === undefined ? []
    : listed.flatMap(({ path }) => supplemental.recordUnavailable!(path) && !availableSupplemental.has(path) ? [path] : []);
  const projectManifests = manifestEntries.flatMap(({ path, oid }) => {
    const bytes = blobs.get(oid)?.bytes;
    return bytes && !generated.has(path) && isClaimedText(bytes) ? [{ path, bytes: snapshotBytes(path, bytes, history) }] : [];
  });
  const licensedHeaders = vendorBannerEntries.flatMap(({ path, oid }) => {
    const details = blobs.get(oid);
    return hasVendorLicenseBanner(details?.head ?? details?.bytes) ? [path] : [];
  });
  const oversizedMeasured = oversizedSources.filter(path => !generated.has(path));
  return { subject: { kind: 'commit', id }, files, blobIds, inventory,
    ...(notices ? { foreignCode: withLicensedHeaders(notices, licensedHeaders) } : {}), generatedExcluded: [...generated].sort(comparePaths),
    ...(supplementalFiles.length ? { supplementalFiles } : {}),
    ...(unavailableSupplementalFiles.length ? { unavailableSupplementalFiles } : {}),
    ...(projectManifests.length ? { projectManifests } : {}),
    ...(oversizedMeasured.length ? { oversizedSources: oversizedMeasured.sort(comparePaths) } : {}),
    ...(oversized.size ? { oversizedClaims: [...oversized].sort(comparePaths) } : {}) };
}

/** Whether the start of a blob holds a NUL byte; git is stopped once it has sent enough to tell. */
function isBinaryBlob(directory: string, oid: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const child = spawn(gitExecutable(), ['--no-replace-objects', 'cat-file', 'blob', oid], { cwd: directory, env: gitEnvironment(), stdio: ['ignore', 'pipe', 'ignore'] });
    let head = Buffer.alloc(0);
    child.on('error', reject);
    child.stdout.on('error', () => {});
    child.stdout.on('data', (chunk: Buffer) => {
      head = Buffer.concat([head, chunk]);
      if (head.length >= binaryProbeBytes) child.kill();
    });
    child.on('close', () => resolve(head.subarray(0, binaryProbeBytes).includes(0)));
  });
}

function snapshotBytes(path: string, bytes: Buffer, history: GitBlobHistory | undefined): Buffer {
  // Inspectors receive mutable byte arrays. Keep retained Git data independent of those inputs.
  return history === undefined ? bytes : history.snapshotCopy(path, bytes);
}

function blobRequests(tracked: readonly GitFile[], sources: readonly GitFile[], claimed: readonly GitFile[],
  heads: ReadonlySet<string> = new Set()): BlobRequest[] {
  const required = new Set(sources.map(({ oid }) => oid));
  const contents = new Set([...required, ...claimed.map(({ oid }) => oid)]);
  const headIds = new Set(tracked.filter(({ path }) => heads.has(path)).map(({ oid }) => oid));
  const byId = new Map(tracked.map(({ oid, size }) => [oid, size]));
  const requests: BlobRequest[] = [];
  for (const [id, size] of byId) {
    if (size !== undefined && size + 128 <= maxBuffer) {
      requests.push({ id, estimatedBytes: size + 128, contents: contents.has(id), ...(headIds.has(id) ? { head: true } : {}) });
    } else if (required.has(id)) {
      requests.push({ id, estimatedBytes: maxBuffer, contents: true });
    }
  }
  return requests;
}
