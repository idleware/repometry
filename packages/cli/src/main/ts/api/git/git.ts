import { realpath } from 'node:fs/promises';
import { execFile, spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { promisify } from 'node:util';
import { comparePaths, isExcludedDirectory, utf8 } from '@repometry/core/internal/model/snapshot.js';
import type { SourceSnapshot } from '@repometry/core/internal/model/snapshot.js';
import { binaryProbeBytes, isClaimedText, maxClaimedFileBytes, maxSourceBytes } from '@repometry/core/internal/model/source.js';
import type { SupplementalFileSelection } from '@repometry/core/internal/model/source.js';
import { rootManifestPriority } from '@repometry/core/internal/model/project-metadata.js';
import { gitExecutable } from './git-executable.js';
import { remoteGitReadEnvironment } from './remote-environment.js';
import { GitBlobHistory, gitBlobBatchBytes } from './blob-history.js';
import { isAttributesFile, maxAttributesFileBytes } from './generated-attributes.js';
import { foreignCodeInventory, hasVendorLicenseBanner, vendorBannerCandidate, withLicensedHeaders } from './foreign-code.js';
import type { BlobRequest } from './blob-history.js';

const git = promisify(execFile);
const maxBuffer = gitBlobBatchBytes + 128;
const oidPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const baseEnv = { ...process.env, GIT_NO_LAZY_FETCH: '1' };

function gitEnvironment(): NodeJS.ProcessEnv {
  return remoteGitReadEnvironment() ?? { ...baseEnv, PATH: process.env.PATH };
}

export async function gitRoot(directory: string): Promise<string> {
  try {
    return (await gitText(directory, ['rev-parse', '--show-toplevel'])).replace(/\r?\n$/, '');
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const reason = `${directory} is not a Git repository`;
    throw new Error(process.env.REPOMETRY_DEBUG === '1' ? `${reason}\n${detail}` : reason, { cause: error });
  }
}

export async function physicalGitRoot(directory: string): Promise<string> {
  return realpath(await gitRoot(directory));
}

export async function gitText(directory: string, args: readonly string[], timeout?: number): Promise<string> {
  const { stdout } = await git(gitExecutable(), ['--no-replace-objects', ...args], { cwd: directory, env: gitEnvironment(), maxBuffer, timeout });
  return stdout;
}

/** Stream the NUL-delimited fields of a Git log fed with full commit IDs. */
export async function readGitLog(directory: string, args: readonly string[], revisions: readonly string[], fieldsPerCommit: number,
  consume: (fields: readonly string[]) => void): Promise<void> {
  const ids = revisions.filter(id => oidPattern.test(id));
  if (ids.length === 0) return;
  return new Promise((resolve, reject) => {
    const child = spawn(gitExecutable(), ['--no-replace-objects', 'log', '-z', ...args, '--stdin', '--'],
      { cwd: directory, env: gitEnvironment() });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (text: string) => {
      if (stderr.length < 4096) stderr += text.slice(0, 4096 - stderr.length);
    });
    let fieldParts: string[] = [];
    let fieldBytes = 0;
    let fields: string[] = [];
    function append(text: string): void {
      fieldBytes += Buffer.byteLength(text);
      if (fieldBytes > maxBuffer) throw new Error('Git log field exceeds the output limit');
      if (text) fieldParts.push(text);
    }
    function failed(error: unknown): void {
      child.kill();
      reject(error);
    }
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      try {
        const parts = text.split('\0');
        const tail = parts.pop()!;
        for (const part of parts) {
          append(part);
          fields.push(fieldParts.join(''));
          fieldParts = [];
          fieldBytes = 0;
          if (fields.length === fieldsPerCommit) {
            consume(fields);
            fields = [];
          }
        }
        append(tail);
      } catch (error) {
        failed(error);
      }
    });
    child.stdout.on('error', failed);
    child.stderr.on('error', failed);
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (code !== 0) reject(new Error(`git log failed (${signal ?? code}): ${stderr.trim()}`));
      else if (fieldBytes || fields.length) reject(new Error('Incomplete Git log record'));
      else resolve();
    });
    child.stdin.on('error', () => {});
    child.stdin.end(`${ids.join('\n')}\n`);
  });
}

export async function gitBytes(directory: string, args: readonly string[], timeout?: number): Promise<Buffer> {
  const result = await git(gitExecutable(), ['--no-replace-objects', ...args], { cwd: directory, env: gitEnvironment(), encoding: 'buffer', maxBuffer, timeout });
  return result.stdout;
}

export async function gitUtf8(directory: string, args: readonly string[], timeout?: number): Promise<string> {
  return utf8(await gitBytes(directory, args, timeout));
}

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

export async function resolveGitCommit(directory: string, revision: string): Promise<string> {
  let output: string;
  try {
    output = await gitText(directory, ['rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`]);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const reason = /not a git repository/i.test(detail) ? `${directory} is not a Git repository` : `${revision} is not a commit in ${directory}`;
    throw new Error(process.env.REPOMETRY_DEBUG === '1' ? `${reason}\n${detail}` : reason, { cause: error });
  }
  const id = output.trim();
  if (!oidPattern.test(id)) throw new Error('Git returned an invalid commit ID');
  return id;
}

/** Commits on the first-parent line of `head` after `base`, oldest first. */
export async function firstParentRange(directory: string, base: string, head: string)
  : Promise<{ readonly base: string; readonly head: string; readonly commits: readonly string[] }> {
  const [from, to] = await Promise.all([startOf(directory, base), resolveGitCommit(directory, head)]);
  const commits = (await gitText(directory, ['rev-list', '--first-parent', '--reverse', from ? `${from}..${to}` : to])).split('\n').filter(Boolean);
  if (!commits.every(id => oidPattern.test(id))) throw new Error('Git returned an invalid commit ID');
  return { base: from, head: to, commits };
}

/** Resolve a range base; a first-parent walk such as HEAD~50 that runs past the first commit starts at the beginning, as ''. */
async function startOf(directory: string, base: string): Promise<string> {
  try {
    return await resolveGitCommit(directory, base);
  } catch (error) {
    const walk = /^(.+?)(?:~\d*|\^)+$/.exec(base);
    if (!walk || !await resolveGitCommit(directory, walk[1]!).catch(() => undefined)) throw error;
    return '';
  }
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
    const tab = entry.indexOf('\t');
    const header = entry.slice(0, tab);
    const match = /^100(?:644|755) blob ([a-f0-9]+)(?: +([0-9]+|-))?$/.exec(header);
    const path = entry.slice(tab + 1);
    const link = !match && trackSymlink?.(path) ? /^120000 blob ([a-f0-9]+)(?: +(?:[0-9]+|-))?$/.exec(header) : null;
    const oid = match?.[1] ?? link?.[1];
    const size = Number(match?.[2]);
    if (oid && oidPattern.test(oid)) entries.push({ path, oid, ...(Number.isSafeInteger(size) ? { size } : {}), ...(link ? { symlink: true } : {}) });
  }
  return entries;
}

interface Pending {
  readonly name: string;
  /** Blob content, or the object ID for a name such as `<revision>^{tree}`. */
  readonly want: 'blob' | 'id';
  readonly resolve: (value: Buffer | string | undefined) => void;
  readonly reject: (error: Error) => void;
}

/**
 * Reads blobs named like `<tree>:<path>` through one long-lived `git cat-file --batch`: requests stream in and answers
 * come back in order. A name Git cannot find reads as undefined. The process keeps Node alive only while it owes answers.
 */
export class GitBlobReader {
  private child?: ChildProcessWithoutNullStreams;
  private readonly pending: Pending[] = [];
  private chunks: Buffer[] = [];
  private buffered = 0;
  private responseBytes = 0;

  constructor(private readonly directory: string) {}

  read(names: readonly string[]): Promise<(Buffer | undefined)[]> {
    return Promise.all(names.map(name => this.request(name, 'blob') as Promise<Buffer | undefined>));
  }

  /** Finish the batch once outstanding requests drain. */
  close(): void {
    this.child?.stdin.end();
  }

  /** The ID of the object a name resolves to, such as the tree of `<revision>^{tree}`. */
  id(name: string): Promise<string | undefined> {
    return this.request(name, 'id') as Promise<string | undefined>;
  }

  private request(name: string, want: Pending['want']): Promise<Buffer | string | undefined> {
    return new Promise((resolve, reject) => {
      if (/[\r\n]/.test(name)) throw new Error('Invalid Git object name');
      const child = this.child ?? this.start();
      if (this.pending.length === 0) setHeld(child, true);
      this.pending.push({ name, want, resolve, reject });
      child.stdin.write(`${name}\n`);
    });
  }

  private start(): ChildProcessWithoutNullStreams {
    const child = spawn(gitExecutable(), ['--no-replace-objects', 'cat-file', '--batch'], { cwd: this.directory, env: gitEnvironment() });
    const errors: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => { if (this.child === child) this.receive(chunk); });
    child.stderr.on('data', (chunk: Buffer) => errors.push(chunk));
    const stop = (error: Error) => this.stop(child, error);
    child.on('error', stop);
    child.stdin.on('error', stop);
    child.on('close', () => stop(new Error(`git cat-file stopped: ${Buffer.concat(errors).toString('utf8').trim()}`)));
    setHeld(child, false);
    this.child = child;
    return child;
  }

  private receive(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.buffered += chunk.length;
    // Git sends large blobs in many pipe chunks. Join them once the declared response is complete.
    if (this.buffered < this.responseBytes) return;
    this.responseBytes = 0;
    let buffer = this.chunks.length === 1 ? chunk : Buffer.concat(this.chunks, this.buffered);
    for (let request = this.pending[0]; request; request = this.pending[0]) {
      const end = buffer.indexOf(10);
      if (end < 0) break;
      const header = buffer.toString('utf8', 0, end);
      if (header === `${request.name} missing`) {
        buffer = buffer.subarray(end + 1);
        this.answer(undefined);
        continue;
      }
      const [, id, type, length] = /^([a-f0-9]+) ([a-z]+) (\d+)$/.exec(header) ?? [];
      const size = Number(length);
      if (!Number.isSafeInteger(size) || (request.want === 'blob' && type !== 'blob')) {
        this.stop(this.child!, new Error(`Unexpected Git object: ${request.name}`));
        return;
      }
      if (buffer.length < end + size + 2) {
        this.responseBytes = end + size + 2;
        break;
      }
      if (buffer[end + size + 1] !== 10) {
        this.stop(this.child!, new Error(`Invalid Git object terminator: ${request.name}`));
        return;
      }
      const result = request.want === 'blob' ? Buffer.from(buffer.subarray(end + 1, end + 1 + size)) : id;
      buffer = buffer.subarray(end + size + 2);
      this.answer(result);
    }
    this.chunks = buffer.length ? [buffer] : [];
    this.buffered = buffer.length;
  }

  private answer(value: Buffer | string | undefined): void {
    const request = this.pending.shift()!;
    if (this.pending.length === 0 && this.child) setHeld(this.child, false);
    request.resolve(value);
  }

  private stop(child: ChildProcessWithoutNullStreams, error: Error): void {
    if (this.child !== child) return;
    this.child = undefined;
    this.chunks = [];
    this.buffered = this.responseBytes = 0;
    for (const request of this.pending.splice(0)) request.reject(error);
    child.kill();
  }
}

/** A reader with nothing to answer must not keep the process running. */
function setHeld(child: ChildProcessWithoutNullStreams, held: boolean): void {
  for (const handle of [child, child.stdout, child.stdin, child.stderr] as unknown as { ref(): void; unref(): void }[]) {
    if (held) handle.ref();
    else handle.unref();
  }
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
  const oversizedSources: string[] = [];
  const entries: GitFile[] = [];
  const requested: GitFile[] = [];
  const large: GitFile[] = [];
  for (const file of tracked) {
    if (isSource(file.path)) {
      if ((file.size ?? 0) > maxSourceBytes) oversizedSources.push(file.path);
      else entries.push(file);
    } else if (claims?.(file.path)) {
      if (file.size !== undefined && file.size > claimLimit(file.path)) large.push(file);
      else requested.push(file);
    }
  }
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

async function readBlobs(directory: string, ids: readonly string[]): Promise<ReadonlyMap<string, Buffer>> {
  const command = git(gitExecutable(), ['--no-replace-objects', 'cat-file', '--batch'], { cwd: directory, env: gitEnvironment(), encoding: 'buffer', maxBuffer });
  command.child.stdin?.on('error', () => {});
  command.child.stdin?.end(`${ids.join('\n')}\n`);
  const { stdout } = await command.catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && typeof error.code === 'number'
      && 'stderr' in error && Buffer.isBuffer(error.stderr)) {
      throw new Error(`git cat-file failed: ${error.stderr.toString('utf8').trim()}`, { cause: error });
    }
    throw error;
  });
  const blobs = new Map<string, Buffer>();

  let cursor = 0;
  for (const oid of ids) {
    const end = stdout.indexOf(10, cursor);
    if (end < 0) throw new Error(`Missing Git blob header: ${oid}`);
    const match = /^([a-f0-9]+) blob (\d+)$/.exec(stdout.toString('ascii', cursor, end));
    const size = Number(match?.[2]);
    const from = end + 1;
    const to = from + size;
    if (match?.[1] !== oid || !Number.isSafeInteger(size) || stdout[to] !== 10) throw new Error(`Invalid Git blob: ${oid}`);
    blobs.set(oid, stdout.subarray(from, to));
    cursor = to + 1;
  }
  return blobs;
}
