import { comparePaths } from '@repometry/core/internal/model/snapshot.js';
import { findingResult, pluginManifestSchema, sourceFiles } from '@repometry/core';
import type { FindingResult, PluginManifest, SourceFile } from '@repometry/core';
import { findExecutable, runProcess } from '@repometry/tool-process';
import type { RunProcess } from '@repometry/tool-process';
import { lintOptions, withCosts } from '@repometry/tool-process/internal/lint-costs.js';
import { lintOutput, lintSnapshot, lintTool } from '@repometry/tool-process/internal/lint-snapshot.js';
import type { Tool } from '@repometry/tool-process/internal/lint-snapshot.js';
import { actionlintFindings } from './report.js';

/** actionlint's configuration files, in the order it prefers them. */
const configs = ['.github/actionlint.yaml', '.github/actionlint.yml'];
/** The workflows actionlint checks, and its configuration files, which the plugin copies with them. */
const include = ['.github/workflows/*.{yml,yaml}', '.github/actionlint.{yml,yaml}'];

/**
 * actionlint prints its JSON report without colors. Empty shellcheck and pyflakes commands keep the report independent of
 * which other tools are installed.
 */
const args = ['-format', '{{json .}}', '-no-color', '-shellcheck=', '-pyflakes='];

/** The actionlint plugin. Tests pass their own process runner and PATH lookup. */
export function actionlintPlugin(run: RunProcess = runProcess, locate: (name: string) => Promise<string | undefined> = findExecutable): PluginManifest {
  return {
    schema: pluginManifestSchema, id: 'actionlint', category: 'maintainability', optionsSchema: lintOptions, include, requires: { tools: ['actionlint'] },
    async create(options, { root }) {
      const tool = await lintTool('actionlint', root, run, locate);
      return {
        ...('version' in tool ? { tools: { actionlint: tool.version } } : {}),
        produces: [{ contract: findingResult.id, persistence: 'report' }],
        operations: [{
          id: 'lint', role: 'inspection', scope: 'repository', inputs: { files: sourceFiles }, output: findingResult,
          execute: async context => withCosts(await lint(context.read('files', sourceFiles), tool, run), options),
        }],
      };
    },
  };
}

/**
 * actionlint's working directory contains the workflows and its configuration at their repository paths. Outside a Git
 * repository it finds neither by itself, so the plugin names both.
 */
async function lint(files: readonly SourceFile[], tool: Tool, run: RunProcess): Promise<FindingResult> {
  if ('failure' in tool) throw new Error(tool.failure);
  return lintSnapshot('actionlint', files, async (directory, written, local) => {
    const workflows = [...written.keys()].filter(path => !configs.includes(path)).sort(comparePaths);
    if (workflows.length === 0) return { measurements: [], findings: [] };
    const config = configs.find(path => written.has(path));
    return lintOutput('actionlint', tool.executable, [...args, ...(config === undefined ? [] : ['-config-file', config]), ...workflows],
      directory, run, local, stdout => ({ measurements: [], findings: actionlintFindings(stdout, directory, new Set(workflows), local) }));
  });
}
