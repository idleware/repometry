import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { promisify } from 'node:util';
import { utf8 } from '@repometry/core/internal/model/snapshot.js';
import { gitBlobBatchBytes } from './blob-history.js';
import { gitExecutable } from './git-executable.js';
import { remoteGitReadEnvironment } from './remote-environment.js';

export const git = promisify(execFile);
export const maxBuffer = gitBlobBatchBytes + 128;
export const oidPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const baseEnv = { ...process.env, GIT_NO_LAZY_FETCH: '1' };

export function gitEnvironment(): NodeJS.ProcessEnv {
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

export async function gitBytes(directory: string, args: readonly string[], timeout?: number): Promise<Buffer> {
  const result = await git(gitExecutable(), ['--no-replace-objects', ...args], { cwd: directory, env: gitEnvironment(), encoding: 'buffer', maxBuffer, timeout });
  return result.stdout;
}

export async function gitUtf8(directory: string, args: readonly string[], timeout?: number): Promise<string> {
  return utf8(await gitBytes(directory, args, timeout));
}
