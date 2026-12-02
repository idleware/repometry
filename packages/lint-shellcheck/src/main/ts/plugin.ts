import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, posix, resolve, sep } from 'node:path';
import { findingResult, pluginManifestSchema, sourceFiles } from '@repometry/core';
import type { Finding, FindingResult, PluginManifest, SourceFile } from '@repometry/core';
import { findExecutable, firstLine, runProcess } from '@repometry/tool-process';
import type { ProcessResult, RunProcess } from '@repometry/tool-process';
import { shellcheckFindings } from './report.js';

/** Limits of one shellcheck run. */
const limits = { timeoutMs: 300_000, maxOutputBytes: 64 * 1024 * 1024 } as const;
const versionLimits = { timeoutMs: 30_000, maxOutputBytes: 1024 * 1024 } as const;
/** File names per shellcheck run stay within this many characters, below the 32 767 of a Windows command line. */
const maxArgumentLength = 24_000;

/** shellcheck's configuration file names, which it looks for in each script's folder and the folders above. */
const configs = new Set(['.shellcheckrc', 'shellcheckrc']);
/** The files the Bash language claims, and shellcheck's configuration files, which the plugin copies with them. */
const include = ['**/*.{sh,bash}', '**/.shellcheckrc', '**/shellcheckrc'];

type Tool = { readonly executable: string; readonly version: string } | { readonly failure: string };

/** The ShellCheck plugin. Tests pass their own process runner and PATH lookup. */
export function shellcheckPlugin(run: RunProcess = runProcess, locate: (name: string) => Promise<string | undefined> = findExecutable): PluginManifest {
  return {
    schema: pluginManifestSchema, id: 'shellcheck', category: 'maintainability', include, requires: { tools: ['shellcheck'] },
    async create(_options, { root }) {
      const tool = await shellcheck(run, locate, root);
      return {
        ...('version' in tool ? { tools: { shellcheck: tool.version } } : {}),
        produces: [{ contract: findingResult.id, persistence: 'report' }],
        operations: [{
          id: 'lint', role: 'inspection', scope: 'repository', inputs: { files: sourceFiles }, output: findingResult,
          execute: context => lint(context.read('files', sourceFiles), tool, run),
        }],
      };
    },
  };
}

async function shellcheck(run: RunProcess, locate: (name: string) => Promise<string | undefined>, root: string): Promise<Tool> {
  const executable = await locate('shellcheck');
  if (executable === undefined) return { failure: 'shellcheck is not on PATH' };
  try {
    const result = await run(executable, ['--version'], { cwd: root, ...versionLimits });
    if (result.exitCode !== 0) return { failure: exited('shellcheck --version', result) };
    const version = /\d+\.\d+\.\d+\S*/.exec(result.stdout)?.[0];
    return version === undefined ? { failure: 'shellcheck --version printed no version' } : { executable, version };
  } catch (error) {
    return { failure: 'shellcheck --version ' + message(error) };
  }
}

/**
 * Lints the inspected snapshot: its files go to a temporary folder with their repository paths, so each script finds the
 * snapshot's `.shellcheckrc` files above it, and shellcheck reads the scripts there, as many per run as one command line holds.
 */
async function lint(files: readonly SourceFile[], tool: Tool, run: RunProcess): Promise<FindingResult> {
  if ('failure' in tool) throw new Error(tool.failure);
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'repometry-shellcheck-')));
  try {
    const scripts: string[] = [];
    for (const { path, bytes } of files) {
      const target = resolve(directory, path);
      if (!target.startsWith(directory + sep)) continue;
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes);
      if (!configs.has(posix.basename(path))) scripts.push(path);
    }
    const local = (text: string) => text.replaceAll(directory + sep, '').replaceAll(directory, '.');
    const findings: Finding[] = [];
    for (const batch of batches(scripts.sort(compare))) {
      let result: ProcessResult;
      try {
        // `--` keeps a file name that starts with a dash from reading as an option.
        result = await run(tool.executable, ['--format=json1', '--', ...batch], { cwd: directory, ...limits });
      } catch (error) {
        throw new Error('shellcheck ' + message(error));
      }
      // shellcheck exits with 1 when it reports an issue, and with 2 to 4 when it cannot read a file or its options.
      if (result.exitCode !== 0 && result.exitCode !== 1) throw new Error(local(exited('shellcheck', result)));
      try {
        findings.push(...shellcheckFindings(result.stdout, directory, new Set(batch), local));
      } catch (error) {
        throw new Error(local(result.exitCode === 1 ? exited('shellcheck', result) : message(error)));
      }
    }
    return { measurements: [], findings };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** Repository paths in runs whose file names fit one command line. */
function batches(paths: readonly string[]): string[][] {
  const runs: string[][] = [];
  let length = Infinity;
  for (const path of paths) {
    if (length + path.length + 1 > maxArgumentLength) {
      runs.push([]);
      length = 0;
    }
    runs.at(-1)!.push(path);
    length += path.length + 1;
  }
  return runs;
}

function exited(command: string, { exitCode, stdout, stderr }: ProcessResult): string {
  const line = firstLine(stderr, stdout);
  return `${command} exited with code ${exitCode}` + (line === undefined ? ' without output' : ': ' + line);
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
