import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { ProcessResult, RunProcess } from './index.js';

export type Tool = { readonly executable: string; readonly version: string } | { readonly failure: string };

export async function lintTool(name: string, root: string, run: RunProcess, locate: (name: string) => Promise<string | undefined>,
  fallback?: (output: string) => string | undefined): Promise<Tool> {
  const executable = await locate(name);
  if (executable === undefined) return { failure: `${name} is not on PATH` };
  const command = `${name} --version`;
  try {
    const result = await run(executable, ['--version'], { cwd: root, timeoutMs: 30_000, maxOutputBytes: 1024 * 1024 });
    if (result.exitCode !== 0) return { failure: exited(command, result) };
    const version = /\d+\.\d+\.\d+\S*/.exec(result.stdout)?.[0] ?? fallback?.(result.stdout);
    return version === undefined ? { failure: `${command} printed no version` } : { executable, version };
  } catch (error) {
    return { failure: command + ' ' + message(error) };
  }
}

export async function lintSnapshot<T>(name: string, files: readonly { readonly path: string; readonly bytes: Uint8Array }[],
  lint: (directory: string, files: ReadonlyMap<string, Uint8Array>, local: (text: string) => string) => Promise<T>): Promise<T> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), `repometry-${name}-`)));
  try {
    const written = new Map<string, Uint8Array>();
    for (const { path, bytes } of files) {
      const target = resolve(directory, path);
      if (!target.startsWith(directory + sep)) continue;
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes);
      written.set(path, bytes);
    }
    return await lint(directory, written, text => text.replaceAll(directory + sep, '').replaceAll(directory, '.'));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function lintOutput<T>(name: string, executable: string, args: readonly string[], directory: string,
  run: RunProcess, local: (text: string) => string, read: (output: string) => T): Promise<T> {
  let result: ProcessResult;
  try {
    result = await run(executable, args, { cwd: directory, timeoutMs: 300_000, maxOutputBytes: 64 * 1024 * 1024 });
  } catch (error) {
    throw new Error(name + ' ' + message(error));
  }
  // Both linters use exit 1 for findings. An invalid report at that exit may explain a tool or configuration failure.
  if (result.exitCode !== 0 && result.exitCode !== 1) throw new Error(local(exited(name, result)));
  try {
    return read(result.stdout);
  } catch (error) {
    throw new Error(local(result.exitCode === 1 ? exited(name, result) : message(error)));
  }
}

/** Runs a Node-based linter on the snapshot under the repository's existing configuration. */
export async function lintNodeBatch<T>({ name, entry, toolDirectory, root, files, run, read }: {
  readonly name: string;
  readonly entry: string;
  readonly toolDirectory: string;
  readonly root: string;
  readonly files: readonly { readonly path: string; readonly bytes: Uint8Array }[];
  readonly run: RunProcess;
  readonly read: (output: string, paths: ReadonlySet<string>) => T;
}): Promise<{ report: T; local: (text: string) => string }> {
  const decoder = new TextDecoder();
  const input = JSON.stringify(files.map(({ path, bytes }) => ({ path, text: decoder.decode(bytes) })));
  let result: ProcessResult;
  try {
    result = await run(process.execPath, [entry, toolDirectory], { cwd: root, input, timeoutMs: 300_000, maxOutputBytes: 64 * 1024 * 1024 });
  } catch (error) {
    throw new Error(name + ' ' + message(error));
  }
  const local = (text: string) => text.replaceAll(root + sep, '').replaceAll(root, '.');
  if (result.exitCode !== 0) throw new Error(local(exited(name, result)));
  try {
    return { report: read(result.stdout, new Set(files.map(({ path }) => path))), local };
  } catch (error) {
    throw new Error(local(message(error)));
  }
}

export function lintPath(value: string | undefined, directory: string): string | undefined {
  if (value === undefined) return undefined;
  const path = relative(directory, resolve(directory, value));
  if (!path || isAbsolute(path) || path.split(sep)[0] === '..') return undefined;
  return path.split(sep).join('/');
}

function exited(command: string, { exitCode, stdout, stderr }: ProcessResult): string {
  const line = firstLine(stderr, stdout);
  return `${command} exited with code ${exitCode}` + (line === undefined ? ' without output' : ': ' + line);
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The first line of a tool's own explanation, for a diagnostic. */
export function firstLine(...texts: readonly string[]): string | undefined {
  for (const text of texts) {
    const line = text.split(/\r?\n/).map(entry => entry.trim()).find(Boolean);
    if (line !== undefined) return line;
  }
  return undefined;
}
