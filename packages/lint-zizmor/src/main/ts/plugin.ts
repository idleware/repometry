import { findingResult, pluginManifestSchema, sourceFiles } from '@repometry/core';
import type { FindingResult, PluginManifest, SourceFile } from '@repometry/core';
import { findExecutable, runProcess } from '@repometry/tool-process';
import type { RunProcess } from '@repometry/tool-process';
import { lintOutput, lintSnapshot, lintTool } from '@repometry/tool-process/internal/lint-snapshot.js';
import type { Tool } from '@repometry/tool-process/internal/lint-snapshot.js';
import { zizmorFindings } from './report.js';

/** zizmor's configuration files, which it looks for in the audited folder and its `.github` folder. */
const configs = new Set(['zizmor.yml', 'zizmor.yaml', '.github/zizmor.yml', '.github/zizmor.yaml']);
/** The workflows, actions and Dependabot files zizmor audits, and its configuration files, which the plugin copies with them. */
const include = ['.github/workflows/*.{yml,yaml}', '**/action.{yml,yaml}', '.github/dependabot.{yml,yaml}', 'zizmor.{yml,yaml}', '.github/zizmor.{yml,yaml}'];

/**
 * zizmor audits the snapshot folder without network requests. `--no-exit-codes` keeps exit 0 for findings, and `--quiet`
 * leaves warnings and errors on stderr, so a failure names its reason.
 */
const args = ['--offline', '--no-exit-codes', '--quiet', '--format', 'json', '.'];

/** The zizmor plugin. Its findings are security issues, which have no cost. Tests pass their own process runner and PATH lookup. */
export function zizmorPlugin(run: RunProcess = runProcess, locate: (name: string) => Promise<string | undefined> = findExecutable): PluginManifest {
  return {
    schema: pluginManifestSchema, id: 'zizmor', category: 'security', include, requires: { tools: ['zizmor'] },
    async create(_options, { root }) {
      const tool = await lintTool('zizmor', root, run, locate);
      return {
        ...('version' in tool ? { tools: { zizmor: tool.version } } : {}),
        produces: [{ contract: findingResult.id, persistence: 'report' }],
        operations: [{
          id: 'lint', role: 'inspection', scope: 'repository', inputs: { files: sourceFiles }, output: findingResult,
          execute: async context => lint(context.read('files', sourceFiles), tool, run),
        }],
      };
    },
  };
}

/** zizmor's working directory contains the audited files and its configuration at their repository paths. */
async function lint(files: readonly SourceFile[], tool: Tool, run: RunProcess): Promise<FindingResult> {
  if ('failure' in tool) throw new Error(tool.failure);
  return lintSnapshot('zizmor', files, async (directory, written, local) => {
    const inputs = new Set([...written.keys()].filter(path => !configs.has(path)));
    // zizmor fails when it finds nothing to audit.
    if (inputs.size === 0) return { measurements: [], findings: [] };
    return lintOutput('zizmor', tool.executable, args, directory, run, local, stdout =>
      ({ measurements: [], findings: zizmorFindings(stdout, directory, inputs, local) }));
  });
}
