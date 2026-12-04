import { posix } from 'node:path';
import { comparePaths } from '@repometry/core/internal/model/snapshot.js';
import { findingResult, pluginManifestSchema, sourceFiles } from '@repometry/core';
import type { Finding, FindingResult, PluginManifest, SourceFile } from '@repometry/core';
import { findExecutable, runProcess } from '@repometry/tool-process';
import type { RunProcess } from '@repometry/tool-process';
import { lintOptions, withCosts } from '@repometry/tool-process/internal/lint-costs.js';
import { lintOutput, lintSnapshot, lintTool } from '@repometry/tool-process/internal/lint-snapshot.js';
import type { Tool } from '@repometry/tool-process/internal/lint-snapshot.js';
import { shellcheckFindings } from './report.js';

/** File names per shellcheck run stay within this many characters, below the 32 767 of a Windows command line. */
const maxArgumentLength = 24_000;

/** shellcheck's configuration file names, which it looks for in each script's folder and the folders above. */
const configs = new Set(['.shellcheckrc', 'shellcheckrc']);
/** The files the Bash language claims, and shellcheck's configuration files, which the plugin copies with them. */
const include = ['**/*.{sh,bash}', '**/.shellcheckrc', '**/shellcheckrc'];

/** The ShellCheck plugin. Tests pass their own process runner and PATH lookup. */
export function shellcheckPlugin(run: RunProcess = runProcess, locate: (name: string) => Promise<string | undefined> = findExecutable): PluginManifest {
  return {
    schema: pluginManifestSchema, id: 'shellcheck', category: 'maintainability', optionsSchema: lintOptions, include, requires: { tools: ['shellcheck'] },
    async create(options, { root }) {
      const tool = await lintTool('shellcheck', root, run, locate);
      return {
        ...('version' in tool ? { tools: { shellcheck: tool.version } } : {}),
        produces: [{ contract: findingResult.id, persistence: 'report' }],
        operations: [{
          id: 'lint', role: 'inspection', scope: 'repository', inputs: { files: sourceFiles }, output: findingResult,
          execute: async context => withCosts(await lint(context.read('files', sourceFiles), tool, run), options),
        }],
      };
    },
  };
}

/** ShellCheck's working directory contains the scripts and their original configuration paths. */
async function lint(files: readonly SourceFile[], tool: Tool, run: RunProcess): Promise<FindingResult> {
  if ('failure' in tool) throw new Error(tool.failure);
  return lintSnapshot('shellcheck', files, async (directory, written, local) => {
    const scripts = files.map(({ path }) => path).filter(path => written.has(path) && !configs.has(posix.basename(path))).sort(comparePaths);
    const findings: Finding[] = [];
    for (const batch of batches(scripts)) {
      // `--` keeps a file name that starts with a dash from reading as an option.
      await lintOutput('shellcheck', tool.executable, ['--format=json1', '--', ...batch], directory, run, local, stdout => {
        findings.push(...shellcheckFindings(stdout, directory, new Set(batch), local));
      });
    }
    return { measurements: [], findings };
  });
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
