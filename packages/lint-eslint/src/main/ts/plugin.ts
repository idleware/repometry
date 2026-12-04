import { sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findingResult, pluginManifestSchema, sourceFiles } from '@repometry/core';
import type { FindingResult, InspectionInputs, PluginManifest, SourceFile } from '@repometry/core';
import { executablePackage, findExecutable, firstLine, packageManifest, runProcess } from '@repometry/tool-process';
import type { ProcessResult, RunProcess } from '@repometry/tool-process';
import { lintOptions, withCosts } from '@repometry/tool-process/internal/lint-costs.js';
import { eslintFindings } from './report.js';

/** Limits of one ESLint run over the snapshot. */
const limits = { timeoutMs: 300_000, maxOutputBytes: 64 * 1024 * 1024 } as const;
const include = ['**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx,vue,astro,svelte}'];
const batch = fileURLToPath(new URL('./batch.js', import.meta.url));

type Tool = { readonly directory: string; readonly version: string } | { readonly failure: string };

/** The ESLint plugin. Tests pass their own process runner and PATH lookup. */
export function eslintPlugin(run: RunProcess = runProcess, locate: (name: string) => Promise<string | undefined> = findExecutable): PluginManifest {
  return {
    schema: pluginManifestSchema, id: 'eslint', category: 'maintainability', optionsSchema: lintOptions, include,
    // The repository's ESLint configuration is code; Repometry runs it only for a local repository.
    requires: { tools: ['eslint'], localRepository: true },
    async create(options, { root }) {
      const tool = await eslint(locate);
      return {
        ...('version' in tool ? { tools: { eslint: tool.version } } : {}),
        produces: [{ contract: findingResult.id, persistence: 'report' }],
        operations: [{
          id: 'lint', role: 'inspection', scope: 'repository', inputs: { files: sourceFiles }, output: findingResult,
          execute: async context => withCosts(await lint(context.read('files', sourceFiles), tool, run, root, context), options),
        }],
      };
    },
  };
}

/** The ESLint package of the eslint executable on PATH, and its version, which `eslint --version` prints. */
async function eslint(locate: (name: string) => Promise<string | undefined>): Promise<Tool> {
  const executable = await locate('eslint');
  if (executable === undefined) return { failure: 'eslint is not on PATH' };
  const directory = await executablePackage(executable, 'eslint');
  if (directory === undefined) return { failure: 'the eslint executable on PATH is not part of an ESLint package' };
  const manifest = await packageManifest(directory);
  const version = typeof manifest?.version === 'string' ? manifest.version : undefined;
  if (version === undefined) return { failure: 'the ESLint package on PATH has no version' };
  // loadESLint, which picks the configuration format as the eslint command does, arrived in 8.57.0.
  const [major = 0, minor = 0] = version.split('.').map(Number);
  if (major < 8 || (major === 8 && minor < 57)) return { failure: `ESLint 8.57.0 or later is required, found ${version}` };
  return { directory, version };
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
