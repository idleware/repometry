// The bounded process runner and executable lookups the linter plugins share. Not part of the plugin API.
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, readFile, realpath, stat } from 'node:fs/promises';
import { basename, delimiter, dirname, join, resolve } from 'node:path';

export interface ProcessRequest {
  readonly cwd: string;
  readonly input?: string;
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
}

export interface ProcessResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs an executable and resolves with its exit code and output; rejects when it cannot start, times out or prints too much. */
export type RunProcess = (command: string, args: readonly string[], request: ProcessRequest) => Promise<ProcessResult>;

const processVariables = ['PATH', 'PATHEXT', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE'];

export function toolEnvironment(additional: readonly string[] = []): NodeJS.ProcessEnv {
  const allowed = new Set([...processVariables, ...additional]);
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => allowed.has(process.platform === 'win32' ? name.toUpperCase() : name)));
}

export const runProcess: RunProcess = (command, args, { cwd, input, timeoutMs, maxOutputBytes }) => new Promise((resolvePromise, reject) => {
  // Node.js starts a Windows batch file only through the shell. The arguments are fixed options and paths without quotes.
  const child = spawn(command, args, { cwd, env: toolEnvironment(), windowsHide: true, shell: /\.(?:bat|cmd)$/i.test(command) });
  const output = { stdout: [] as Buffer[], stderr: [] as Buffer[] };
  let size = 0;
  let failure: Error | undefined;
  const stop = (error: Error) => {
    failure ??= error;
    child.kill('SIGKILL');
  };
  const timer = setTimeout(() => stop(new Error(`timed out after ${Math.round(timeoutMs / 1000)} s`)), timeoutMs);
  for (const stream of ['stdout', 'stderr'] as const) {
    child[stream].on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxOutputBytes) stop(new Error(`printed more than ${Math.round(maxOutputBytes / 1048576)} MiB`));
      else output[stream].push(chunk);
    });
  }
  let settled = false;
  const settle = (error: Error | undefined, result?: ProcessResult) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    if (error) reject(error);
    else resolvePromise(result!);
  };
  child.on('error', error => settle(new Error('could not start: ' + error.message)));
  child.on('close', (code, signal) => {
    if (failure || code === null) settle(failure ?? new Error('stopped by ' + String(signal)));
    else settle(undefined, { exitCode: code, stdout: Buffer.concat(output.stdout).toString('utf8'),
      stderr: Buffer.concat(output.stderr).toString('utf8') });
  });
  // A tool that exits before reading its input closes the pipe; its exit code tells what happened.
  child.stdin.on('error', () => undefined);
  child.stdin.end(input);
});

/** The first executable with this name on PATH, as the plugin requirement found it, or undefined. */
export async function findExecutable(name: string, path = process.env.PATH ?? ''): Promise<string | undefined> {
  const windows = process.platform === 'win32';
  const extensions = windows ? (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';') : [''];
  for (const directory of path.split(delimiter)) {
    if (!directory) continue;
    for (const extension of extensions) {
      const candidate = resolve(directory, name + extension);
      try {
        if (!(await stat(candidate)).isFile()) continue;
        await access(candidate, windows ? constants.F_OK : constants.X_OK);
        return candidate;
      } catch {
        // Not an executable file here; try the next candidate.
      }
    }
  }
  return undefined;
}

/** The first line of a tool's own explanation, for a diagnostic. */
export function firstLine(...texts: readonly string[]): string | undefined {
  for (const text of texts) {
    const line = text.split(/\r?\n/).map(entry => entry.trim()).find(Boolean);
    if (line !== undefined) return line;
  }
  return undefined;
}

/**
 * The folder of the npm package `name` that an executable belongs to, or undefined. An npm executable links to the
 * package's script; a Windows command shim sits in node_modules/.bin beside the package.
 */
export async function executablePackage(executable: string, name: string): Promise<string | undefined> {
  try {
    for (let directory = dirname(await realpath(executable)); ; directory = dirname(directory)) {
      const manifest = await packageManifest(directory);
      if (manifest !== undefined) return manifest.name === name ? directory : besideBin(executable, name);
      if (dirname(directory) === directory) return besideBin(executable, name);
    }
  } catch {
    return undefined;
  }
}

async function besideBin(executable: string, name: string): Promise<string | undefined> {
  if (basename(dirname(executable)) !== '.bin') return undefined;
  const directory = join(dirname(dirname(executable)), name);
  return (await packageManifest(directory))?.name === name ? directory : undefined;
}

/** A folder's package.json: undefined when there is none, an empty record when it cannot be read as an object. */
export async function packageManifest(directory: string): Promise<Record<string, unknown> | undefined> {
  try {
    const value: unknown = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
    return isRecord(value) ? value : {};
  } catch (error) {
    if (isRecord(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return undefined;
    return {};
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
