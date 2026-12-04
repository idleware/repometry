import { findingResult, pluginManifestSchema, sourceFiles } from '@repometry/core';
import type { FindingResult, PluginManifest, SourceFile } from '@repometry/core';
import { findExecutable, firstLine, runProcess } from '@repometry/tool-process';
import type { RunProcess } from '@repometry/tool-process';
import { lintOptions, withCosts } from '@repometry/tool-process/internal/lint-costs.js';
import { lintOutput, lintSnapshot, lintTool } from '@repometry/tool-process/internal/lint-snapshot.js';
import type { Tool } from '@repometry/tool-process/internal/lint-snapshot.js';
import { oxlintFindings } from './report.js';

/** The files oxlint lints, and its JSON config and ignore files, which the plugin copies with them. */
const include = ['**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx,vue,astro,svelte}', '**/.oxlintrc.json', '**/.oxlintrc.jsonc', '.eslintignore'];

/** The oxlint plugin. Tests pass their own process runner and PATH lookup. */
export function oxlintPlugin(run: RunProcess = runProcess, locate: (name: string) => Promise<string | undefined> = findExecutable): PluginManifest {
  return {
    schema: pluginManifestSchema, id: 'oxlint', category: 'maintainability', optionsSchema: lintOptions, include, requires: { tools: ['oxlint'] },
    async create(options, { root }) {
      const tool = await lintTool('oxlint', root, run, locate, firstLine);
      return {
        ...('version' in tool ? { tools: { oxlint: tool.version } } : {}),
        produces: [{ contract: findingResult.id, persistence: 'report' }],
        operations: [{
          id: 'lint', role: 'inspection', scope: 'repository', inputs: { files: sourceFiles }, output: findingResult,
          execute: async context => withCosts(await lint(context.read('files', sourceFiles), tool, run), options),
        }],
      };
    },
  };
}

async function lint(files: readonly SourceFile[], tool: Tool, run: RunProcess): Promise<FindingResult> {
  if ('failure' in tool) throw new Error(tool.failure);
  return lintSnapshot('oxlint', files, (directory, written, local) =>
    lintOutput('oxlint', tool.executable, ['--format', 'json', '--no-error-on-unmatched-pattern', '.'], directory, run, local,
      stdout => ({ measurements: [], findings: oxlintFindings(stdout, directory, written) })));
}
