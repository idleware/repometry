import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { gitExecutable } from './git-executable.js';
import { git, gitEnvironment, maxBuffer } from './git-process.js';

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
      const remainder = this.receiveResponse(buffer, request);
      if (!remainder) break;
      buffer = remainder;
    }
    if (!this.child) return;
    this.chunks = buffer.length ? [buffer] : [];
    this.buffered = buffer.length;
  }

  private receiveResponse(buffer: Buffer, request: Pending): Buffer | undefined {
    const headerEnd = buffer.indexOf(10);
    if (headerEnd < 0) return;
    const header = buffer.toString('utf8', 0, headerEnd);
    const bodyStart = headerEnd + 1;
    if (header === `${request.name} missing`) {
      this.answer(undefined);
      return buffer.subarray(bodyStart);
    }
    const [, id, type, length] = /^([a-f0-9]+) ([a-z]+) (\d+)$/.exec(header) ?? [];
    const size = Number(length);
    if (!Number.isSafeInteger(size) || (request.want === 'blob' && type !== 'blob')) {
      this.stop(this.child!, new Error(`Unexpected Git object: ${request.name}`));
      return;
    }
    const bodyEnd = bodyStart + size;
    if (buffer.length <= bodyEnd) {
      this.responseBytes = bodyEnd + 1;
      return;
    }
    if (buffer[bodyEnd] !== 10) {
      this.stop(this.child!, new Error(`Invalid Git object terminator: ${request.name}`));
      return;
    }
    this.answer(request.want === 'blob' ? Buffer.from(buffer.subarray(bodyStart, bodyEnd)) : id);
    return buffer.subarray(bodyEnd + 1);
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

export async function readBlobs(directory: string, ids: readonly string[]): Promise<ReadonlyMap<string, Buffer>> {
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
