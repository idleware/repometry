import { sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findingResult, pluginManifestSchema, sourceFiles } from '@repometry/core';
import type { FindingResult, InspectionInputs, PluginManifest, SourceFile } from '@repometry/core';
import { executablePackage, findExecutable, firstLine, packageManifest, runProcess } from '@repometry/tool-process';
import type { ProcessResult, RunProcess } from '@repometry/tool-process';
import { lintOptions, withCosts } from '@repometry/tool-process/internal/lint-costs.js';
import { stylelintFindings } from './report.js';

/** Limits of one Stylelint run over the snapshot. */
const limits = { timeoutMs: 300_000, maxOutputBytes: 64 * 1024 * 1024 } as const;
const include = ['**/*.{css,scss,sass,less}'];
const batch = fileURLToPath(new URL('./batch.js', import.meta.url));

type Tool = { readonly directory: string; readonly version: string } | { readonly failure: string };

/** The Stylelint plugin. Tests pass their own process runner and PATH lookup. */
export function stylelintPlugin(run: RunProcess = runProcess, locate: (name: string) => Promise<string | undefined> = findExecutable): PluginManifest {
  return {
    schema: pluginManifestSchema, id: 'stylelint', category: 'maintainability', optionsSchema: lintOptions, include,
    // The repository's Stylelint configuration is code; Repometry runs it only for a local repository.
    requires: { tools: ['stylelint'], localRepository: true },
    async create(options, { root }) {
      const tool = await stylelint(locate);
      return {
        ...('version' in tool ? { tools: { stylelint: tool.version } } : {}),
        produces: [{ contract: findingResult.id, persistence: 'report' }],
        operations: [{
          id: 'lint', role: 'inspection', scope: 'repository', inputs: { files: sourceFiles }, output: findingResult,
          execute: async context => withCosts(await lint(context.read('files', sourceFiles), tool, run, root, context), options),
        }],
      };
    },
  };
}

/** The Stylelint package of the stylelint executable on PATH, and its version. */
async function stylelint(locate: (name: string) => Promise<string | undefined>): Promise<Tool> {
  const executable = await locate('stylelint');
  if (executable === undefined) return { failure: 'stylelint is not on PATH' };
  const directory = await executablePackage(executable, 'stylelint');
  if (directory === undefined) return { failure: 'the stylelint executable on PATH is not part of a Stylelint package' };
  const manifest = await packageManifest(directory);
  const version = typeof manifest?.version === 'string' ? manifest.version : undefined;
  return version === undefined ? { failure: 'the Stylelint package on PATH has no version' } : { directory, version };
}

/**
 * Lints the inspected snapshot's files with the configuration on disk from the repository root. One Node.js process loads
 * Stylelint and lints each file's snapshot text, as `stylelint --stdin-filename PATH` would.
 */
async function lint(files: readonly SourceFile[], tool: Tool, run: RunProcess, root: string,
  context: Pick<InspectionInputs, 'emitDiagnostic'>): Promise<FindingResult> {
  if ('failure' in tool) throw new Error(tool.failure);
  if (files.length === 0) return { measurements: [], findings: [] };
  const decoder = new TextDecoder();
  const input = JSON.stringify(files.map(({ path, bytes }) => ({ path, text: decoder.decode(bytes) })));
  let result: ProcessResult;
  try {
    result = await run(process.execPath, [batch, tool.directory], { cwd: root, input, ...limits });
  } catch (error) {
    throw new Error('stylelint ' + (error instanceof Error ? error.message : String(error)));
  }
  const local = (text: string) => text.replaceAll(root + sep, '').replaceAll(root, '.');
  if (result.exitCode !== 0) {
    const line = firstLine(result.stderr, result.stdout);
    throw new Error(local(`stylelint exited with code ${result.exitCode}` + (line === undefined ? ' without output' : ': ' + line)));
  }
  let linted: ReturnType<typeof stylelintFindings>;
  try {
    linted = stylelintFindings(result.stdout, new Set(files.map(({ path }) => path)));
  } catch (error) {
    throw new Error(local(error instanceof Error ? error.message : String(error)));
  }
  const { findings, failures, invalidOptions } = linted;
  for (const option of invalidOptions) context.emitDiagnostic?.('stylelint reported an invalid option: ' + local(option));
  for (const { path, error } of failures) context.emitDiagnostic?.('stylelint could not lint the file: ' + local(error), path);
  return { measurements: [], findings };
}
