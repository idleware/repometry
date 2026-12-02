import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { findingResult, pluginManifestSchema, sourceFiles } from '@repometry/core';
import type { FindingResult, PluginManifest, SourceFile } from '@repometry/core';
import { findExecutable, firstLine, runProcess } from '@repometry/tool-process';
import type { ProcessResult, RunProcess } from '@repometry/tool-process';
import { oxlintFindings } from './report.js';

/** Limits of one oxlint run. */
const limits = { timeoutMs: 300_000, maxOutputBytes: 64 * 1024 * 1024 } as const;
const versionLimits = { timeoutMs: 30_000, maxOutputBytes: 1024 * 1024 } as const;

/** The files oxlint lints, and its JSON config and ignore files, which the plugin copies with them. */
const include = ['**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx,vue,astro,svelte}', '**/.oxlintrc.json', '**/.oxlintrc.jsonc', '.eslintignore'];

type Tool = { readonly executable: string; readonly version: string } | { readonly failure: string };

/** The oxlint plugin. Tests pass their own process runner and PATH lookup. */
export function oxlintPlugin(run: RunProcess = runProcess, locate: (name: string) => Promise<string | undefined> = findExecutable): PluginManifest {
  return {
    schema: pluginManifestSchema, id: 'oxlint', category: 'maintainability', include, requires: { tools: ['oxlint'] },
    async create(_options, { root }) {
      const tool = await oxlint(run, locate, root);
      return {
        ...('version' in tool ? { tools: { oxlint: tool.version } } : {}),
        produces: [{ contract: findingResult.id, persistence: 'report' }],
        operations: [{
          id: 'lint', role: 'inspection', scope: 'repository', inputs: { files: sourceFiles }, output: findingResult,
          execute: context => lint(context.read('files', sourceFiles), tool, run),
        }],
      };
    },
  };
}

async function oxlint(run: RunProcess, locate: (name: string) => Promise<string | undefined>, root: string): Promise<Tool> {
  const executable = await locate('oxlint');
  if (executable === undefined) return { failure: 'oxlint is not on PATH' };
  try {
    const result = await run(executable, ['--version'], { cwd: root, ...versionLimits });
    if (result.exitCode !== 0) return { failure: exited('oxlint --version', result) };
    const version = /\d+\.\d+\.\d+\S*/.exec(result.stdout)?.[0] ?? firstLine(result.stdout);
    return version === undefined ? { failure: 'oxlint --version printed no version' } : { executable, version };
  } catch (error) {
    return { failure: 'oxlint --version ' + message(error) };
  }
}

/** Lints the inspected snapshot: its files go to a temporary folder with their repository paths, and oxlint runs there. */
async function lint(files: readonly SourceFile[], tool: Tool, run: RunProcess): Promise<FindingResult> {
  if ('failure' in tool) throw new Error(tool.failure);
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'repometry-oxlint-')));
  try {
    const written = new Map<string, Uint8Array>();
    for (const { path, bytes } of files) {
      const target = resolve(directory, path);
      if (!target.startsWith(directory + sep)) continue;
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes);
      written.set(path, bytes);
    }
    let result: ProcessResult;
    try {
      result = await run(tool.executable, ['--format', 'json', '--no-error-on-unmatched-pattern', '.'], { cwd: directory, ...limits });
    } catch (error) {
      throw new Error('oxlint ' + message(error));
    }
    const local = (text: string) => text.replaceAll(directory + sep, '').replaceAll(directory, '.');
    // oxlint exits with 1 when it reports an error, and also when it cannot read its configuration.
    if (result.exitCode !== 0 && result.exitCode !== 1) throw new Error(local(exited('oxlint', result)));
    try {
      return { measurements: [], findings: oxlintFindings(result.stdout, directory, written) };
    } catch (error) {
      throw new Error(local(result.exitCode === 1 ? exited('oxlint', result) : message(error)));
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function exited(command: string, { exitCode, stdout, stderr }: ProcessResult): string {
  const line = firstLine(stderr, stdout);
  return `${command} exited with code ${exitCode}` + (line === undefined ? ' without output' : ': ' + line);
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
