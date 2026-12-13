import { spawn } from 'node:child_process';
import { binaryProbeBytes } from '@repometry/core/internal/model/source.js';
import type { BlobRequest, GitBlobHistory } from './blob-history.js';
import { gitExecutable } from './git-executable.js';
import { gitEnvironment, maxBuffer } from './git-process.js';
import type { GitFile } from './git-tree.js';

export async function oversizedClaims(directory: string, large: readonly GitFile[], history: GitBlobHistory | undefined): Promise<Set<string>> {
  const binary = new Set<string>();
  for (const { path, oid } of large) {
    const probe = () => isBinaryBlob(directory, oid);
    if (await (history ? history.isBinary(oid, probe) : probe())) binary.add(path);
  }
  return new Set(large.filter(({ path }) => !binary.has(path)).map(({ path }) => path));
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

export function blobRequests(tracked: readonly GitFile[], sources: readonly GitFile[], claimed: readonly GitFile[],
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
