import { readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findingResult, pluginManifestSchema, sourceFiles } from '@repometry/core';
import type { FindingResult, InspectionInputs, PluginManifest, SourceFile } from '@repometry/core';
import { isRecord } from '@repometry/core/internal/model/plugin-data.js';
import { eslintFindings } from './report.js';
import { findExecutable, firstLine, runProcess } from './process.js';
import type { ProcessResult, RunProcess } from './process.js';

/** Limits of one ESLint run over the snapshot. */
const limits = { timeoutMs: 300_000, maxOutputBytes: 64 * 1024 * 1024 } as const;
const include = ['**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx,vue,astro,svelte}'];
const batch = fileURLToPath(new URL('./batch.js', import.meta.url));

type Tool = { readonly directory: string; readonly version: string } | { readonly failure: string };

/** The ESLint plugin. Tests pass their own process runner and PATH lookup. */
export function eslintPlugin(run: RunProcess = runProcess, locate: (name: string) => Promise<string | undefined> = findExecutable): PluginManifest {
  return {
    schema: pluginManifestSchema, id: 'eslint', category: 'maintainability', include,
    // The repository's ESLint configuration is code; Repometry runs it only for a local repository.
    requires: { tools: ['eslint'], localRepository: true },
    async create(_options, { root }) {
      const tool = await eslint(locate);
      return {
        ...('version' in tool ? { tools: { eslint: tool.version } } : {}),
        produces: [{ contract: findingResult.id, persistence: 'report' }],
        operations: [{
          id: 'lint', role: 'inspection', scope: 'repository', inputs: { files: sourceFiles }, output: findingResult,
          execute: context => lint(context.read('files', sourceFiles), tool, run, root, context),
        }],
      };
    },
  };
}

/** The ESLint package of the eslint executable on PATH, and its version, which `eslint --version` prints. */
async function eslint(locate: (name: string) => Promise<string | undefined>): Promise<Tool> {
  const executable = await locate('eslint');
  if (executable === undefined) return { failure: 'eslint is not on PATH' };
  const directory = await eslintPackage(executable).catch(() => undefined);
  if (directory === undefined) return { failure: 'the eslint executable on PATH is not part of an ESLint package' };
  const manifest = await packageManifest(directory);
  const version = typeof manifest?.version === 'string' ? manifest.version : undefined;
  if (version === undefined) return { failure: 'the ESLint package on PATH has no version' };
  // loadESLint, which picks the configuration format as the eslint command does, arrived in 8.57.0.
  const [major = 0, minor = 0] = version.split('.').map(Number);
  if (major < 8 || (major === 8 && minor < 57)) return { failure: `ESLint 8.57.0 or later is required, found ${version}` };
  return { directory, version };
}

/** An npm executable links to the package's script; a Windows command shim sits in node_modules/.bin beside it. */
async function eslintPackage(executable: string): Promise<string | undefined> {
  for (let directory = dirname(await realpath(executable)); ; directory = dirname(directory)) {
    const manifest = await packageManifest(directory);
    if (manifest !== undefined) return manifest.name === 'eslint' ? directory : besideBin(executable);
    if (dirname(directory) === directory) return besideBin(executable);
  }
}

async function besideBin(executable: string): Promise<string | undefined> {
  if (basename(dirname(executable)) !== '.bin') return undefined;
  const directory = join(dirname(dirname(executable)), 'eslint');
  return (await packageManifest(directory))?.name === 'eslint' ? directory : undefined;
}

async function packageManifest(directory: string): Promise<Record<string, unknown> | undefined> {
  try {
    const value: unknown = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
    return isRecord(value) ? value : {};
  } catch (error) {
    if (isRecord(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return undefined;
    return {};
  }
}

/**
 * Lints the inspected snapshot's files with the configuration on disk at the repository root. One Node.js process loads
 * ESLint and its configuration once and lints each file's snapshot text, as `eslint --stdin --stdin-filename` would.
 */
async function lint(files: readonly SourceFile[], tool: Tool, run: RunProcess, root: string,
  context: Pick<InspectionInputs, 'emitDiagnostic'>): Promise<FindingResult> {
  if ('failure' in tool) throw new Error(tool.failure);
  const decoder = new TextDecoder();
  const input = JSON.stringify(files.map(({ path, bytes }) => ({ path, text: decoder.decode(bytes) })));
  let result: ProcessResult;
  try {
    result = await run(process.execPath, [batch, tool.directory], { cwd: root, input, ...limits });
  } catch (error) {
    throw new Error('eslint ' + (error instanceof Error ? error.message : String(error)));
  }
  const local = (text: string) => text.replaceAll(root + sep, '').replaceAll(root, '.');
  if (result.exitCode !== 0) {
    const line = firstLine(result.stderr, result.stdout);
    throw new Error(local(`eslint exited with code ${result.exitCode}` + (line === undefined ? ' without output' : ': ' + line)));
  }
  let linted: ReturnType<typeof eslintFindings>;
  try {
    linted = eslintFindings(result.stdout, new Set(files.map(({ path }) => path)));
  } catch (error) {
    throw new Error(local(error instanceof Error ? error.message : String(error)));
  }
  const { findings, failures } = linted;
  for (const { path, error } of failures) context.emitDiagnostic?.('eslint could not lint the file: ' + local(error), path);
  return { measurements: [], findings };
}
