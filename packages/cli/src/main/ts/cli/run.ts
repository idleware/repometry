import { diagnosticLine } from '@repometry/core/internal/model/diagnostic-text.js';
import { statSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, relative, resolve, sep } from 'node:path';
import { gitRoot, gitText, gitTreeFiles, resolveGitCommit } from '../api/git/git.js';
import { sourceRemotes } from '../api/git/local-sources.js';
import { isRepositoryUrl, parseRepositoryUrl, withCachedRepository } from '../api/git/remote-repository.js';
import { gitReportObjects } from '../api/git/git-reader.js';
import { cacheRoot, clearCaches } from '../api/cache/root.js';
import { gitHubPullRequest, writeGitHubReview } from '../api/gh/github.js';
import type { Distribution } from '../compose/distribution.js';
import { detectMissingLanguages } from '../compose/language-discovery.js';
import { resolveReviewRevisions, reviewResolved, reviewExitCode, reviewReason } from '../compose/review.js';
import { effectivePlugins } from '../compose/plugin-list.js';
import { repositoryName, resolveSourceLocator } from '../compose/sources.js';
import { validSubjectId } from '@repometry/core/internal/model/report.js';
import type { Report } from '@repometry/core/internal/model/report.js';
import { isExcludedDirectory } from '@repometry/core/internal/model/snapshot.js';
import { sourceExclusionMatcher } from '@repometry/core/internal/profile/exclusions.js';
import { exportProjects, exportSite } from '@repometry/report/internal/site.js';
import { viewerChange, fileMetrics } from '@repometry/report/internal/projections.js';
import { pullReviewMarkdown } from '@repometry/report/internal/markdown/pull-review.js';
import { LocalObjectStore, checkStore } from '@repometry/report/internal/store.js';
import type { ReportReader } from '@repometry/report/internal/inspection.js';
import { dispatch, flag, option } from './arguments.js';
import { inspectionSummary, runAnalysis } from './analyze-command.js';
import { count, port } from './numeric-options.js';
import type { Command, Invocation, Shortcut } from './arguments.js';
import { fileOption } from './config-path.js';
import { configFile, listOption, readConfig, readDisplayConfig, readReviewConfig } from './config.js';
import { installedDistribution } from './distribution.js';
import type { CliDistribution } from './distribution.js';
import { fileThreads } from './range-inspection.js';
import { importerIds, inspectionInputs } from './imports.js';
import { displayLanguages, outputReports, reporterIds } from './reporting.js';
import { viewTarget } from './view-target.js';
import { preferWasmBaseline } from './wasm-tiering.js';
import { parseRange } from './revisions.js';
import { reportContext, repositoryContext, writableStore } from './store.js';
import { lineProgress, timed } from '@repometry/core/internal/model/progress.js';
import type { CommandProgress } from '@repometry/core/internal/model/progress.js';

const configOptions = { config: option('FILE|JSON', 'Read a different JSON configuration, or take it inline.'), 'no-config': flag('Skip configuration.') };
const importOption = option('FORMAT=PATH', 'Import a report produced by another tool. Repeatable.', { multiple: true });
const excludeOption = option('PATTERN', 'Exclude a path or glob. Repeatable.', { multiple: true });
const sourceOption = option('auto|none|ID[:SPEC]', 'Select where the report reads source files.');
const ciOption = option('PROVIDER', 'Send CI output to github or none.');
const repoOption = option('DIR|URL', 'Run in the given repository.', { short: 'C' });
const storeOption = option('PATH|git:REF', 'Select a report store.');
const storageOptions = { repo: repoOption, store: storeOption };
const concurrencyOption = option('N', 'Maximum local analysis workers for a range. Defaults to the available cores.');
const portOption = option('PORT', 'Listen on this localhost port.');
const displayOptions = {
  ...configOptions, branch: option('NAME', 'Name the branch shown in the report.'), title: option('NAME', 'Set the report title.'),
};

function commands({ distribution, name }: CliDistribution): Readonly<Record<string, Command>> {
  const entries: Record<string, Command> = {
    analyze: {
      description: 'Analyze and save one revision or a range of commits.', parameters: '[REVISION | BASE..[HEAD]]', max: 1,
      options: { ...configOptions, ...storageOptions, 'working-tree': flag('Analyze the working directory.'),
        'skip-saved': flag('Reuse an inspection if its inputs match.'),
        concurrency: concurrencyOption,
        import: importOption,
        exclude: excludeOption, 'import-root': option('DIR', 'Resolve scanner locations relative to this directory.') },
      run: input => runAnalysis(input, distribution, print),
    },
    show: {
      description: 'Print a saved report.', parameters: 'REVISION|DIGEST', min: 1, max: 1,
      options: { ...storageOptions, files: flag('Print file metrics.') }, run: input => show(input, distribution),
    },
    history: { description: 'List saved inspections.', options: storageOptions, async run(input) {
      const { store } = await reportContext(input);
      print({ schema: 'urn:repometry:schema:inspection-history:1', inspections: (await store.reader.list()).map(inspectionSummary) });
    } },
    review: {
      description: 'Report the issues a change adds or makes worse on the lines it changes.', parameters: 'BASE [HEAD] | BASE..[HEAD]', min: 1, max: 2,
      options: { ...configOptions, repo: repoOption, import: importOption, exclude: excludeOption, ci: ciOption,
        pull: option('NUMBER', 'Name the pull or merge request in the result.'),
        markdown: option('PATH', 'Also write the result as a Markdown review comment.'),
        html: option('DIR', 'Also write the change as an HTML report.') }, run: input => review(input, distribution),
    },
    report: {
      description: 'Render HTML, JSON or Code Quality in .repometry/report by default.', parameters: `[${reporterIds.join('|')}[=PATH]]...`, max: Infinity,
      options: { ...displayOptions, ...storageOptions, source: sourceOption },
      async run(input) {
        const { root, store } = await reportContext(input);
        const config = await readDisplayConfig(root, input, distribution);
        print({ schema: 'urn:repometry:schema:render-result:1', reports: await outputReports(root, store, input, config, distribution) });
      },
    },
    view: {
      description: 'Open a repository, store or exported site locally.', parameters: '[TARGET]', max: 1,
      options: { ...displayOptions, store: storeOption, port: portOption, source: sourceOption },
      async run(input) {
        const listen = port(input.text('port') ?? '0');
        await useRepository(input, input.args[0], async resolved => announce(await viewTarget(resolved, listen, distribution)), false);
      },
    },
    projects: {
      description: 'Generate a projects index.', parameters: '[DIR]', max: 1,
      async run(input) {
        const destination = resolve(input.args[0] ?? '.');
        print({ schema: 'urn:repometry:schema:projects-result:1', destination, projects: await exportProjects(destination) });
      },
    },
    plugins: { description: 'List effective plugins and supported formats.', options: { ...configOptions, repo: repoOption },
      async run(input) {
        const { root, repository } = await repositoryContext(input);
        const config = await readConfig(root, input, true, distribution);
        const missingLanguagePlugins = repository === undefined ? [] : await discoverHead(repository, config);
        print({ schema: 'urn:repometry:schema:plugin-list:2', distribution: name, plugins: effectivePlugins(config.plugins, config.parsers),
          importers: importerIds, reporters: reporterIds, ci: ['github'], stores: ['local', 'git'], missingLanguagePlugins });
      },
    },
    cache: {
      description: 'Find or clear the system cache.', parameters: 'path|clear', min: 1, max: 1,
      async run(input) {
        const action = input.args[0];
        if (action !== 'path' && action !== 'clear') throw new Error('Use cache path or cache clear');
        const path = cacheRoot();
        const cleared = action === 'clear' ? await clearCaches(path) : undefined;
        print({ schema: 'urn:repometry:schema:cache-result:1', path, cleared });
      },
    },
    store: {
      description: 'Check saved inspections and repair what can be restored.', parameters: 'check', min: 1, max: 1,
      options: {
        ...storageOptions, repair: flag('Restore missing data from a copy and remove old unreferenced objects.'),
        from: option('PATH|git:REF', 'The copy: another store or a storage branch.'),
      },
      async run(input) {
        if (input.args[0] !== 'check') throw new Error('Use store check');
        const from = input.text('from');
        const repair = input.flag('repair');
        if (from !== undefined && !repair) throw new Error('--from requires --repair');
        const { directory, root, store } = await reportContext(input);
        const path = writableStore(store);
        const source = from === undefined ? undefined
          : from.startsWith('git:') ? await gitReportObjects(root, from.slice(4)) : new LocalObjectStore(resolve(directory, from)).source();
        const result = await checkStore(path, repair ? { from: source } : undefined);
        print({ ...result, store: path });
        if (!repair && result.unreferenced > 0 && result.problems.length === 0) {
          process.stderr.write('Rerun with --repair to remove unreferenced objects older than one hour.\n');
        }
        return result.problems.length ? 3 : 0;
      },
    },
  };
  return Object.fromEntries(Object.entries(entries).map(([name, entry]) => [name, entry.options?.repo === undefined ? entry : {
    // Only analysis needs the remote's latest commits; the other commands read what the clone already holds.
    ...entry, run: (input: Invocation) => useRepository(input, input.text('repo'), entry.run, name === 'analyze' || name === 'review'),
  }]));
}

function analyzeAndView(distribution?: Distribution): Shortcut {
  return {
    description: 'Analyze a repository and show its report locally.',
    parameters: '[REVISION | BASE..[HEAD]]', min: 1, max: 2,
    options: { ...displayOptions, store: storeOption, port: portOption, source: sourceOption, concurrency: concurrencyOption, exclude: excludeOption },
    matches(target) {
      return isRepositoryUrl(target) || target === '.' || target === '..' || /^\.\.?[/\\]|^[/\\]|^[a-z]:[/\\]/i.test(target)
        || statSync(target, { throwIfNoEntry: false })?.isDirectory() === true;
    },
    async run(input) {
      const [target, ...args] = input.args;
      const listen = port(input.text('port') ?? '0');
      const run = { ...input, args, flag: (name: string) => name === 'skip-saved' || input.flag(name) };
      return useRepository(run, target, async repository => {
        const resolved = repository.directory === undefined ? { ...repository, directory: resolve(target!) } : repository;
        // The report shows the result; stderr has the progress, so stdout stays quiet.
        const code = await runAnalysis(resolved, distribution, () => {});
        if (code !== 130) announce(await viewTarget(resolved, listen, distribution));
        return code;
      });
    },
  };
}

async function useRepository<T>(input: Invocation, target: string | undefined, run: (invocation: Invocation) => T | Promise<T>,
  refresh = true): Promise<T> {
  const remote = target === undefined ? undefined : parseRepositoryUrl(target);
  if (remote === undefined) return run(input);
  return withCachedRepository(cacheRoot(), remote, async directory => run({ ...input, directory, remote: true }), undefined, { refresh });
}

async function discoverHead(repository: string, config: Awaited<ReturnType<typeof readConfig>>) {
  const head = await resolveGitCommit(repository, 'HEAD').catch(() => undefined);
  if (head === undefined) return [];
  const inventory = detectMissingLanguages(config.plugins);
  const excludes = sourceExclusionMatcher(config.exclude);
  for (const { path } of await gitTreeFiles(repository, head)) {
    if (!excludes(path) && !path.split('/').slice(0, -1).some(isExcludedDirectory)) inventory.record(path);
  }
  return inventory.results();
}

async function show(input: Invocation, distribution?: Distribution) {
  const { root, store } = await reportContext(input);
  const ref = input.args[0]!;
  const id = await commitId(root, ref);
  let report: Report;
  try {
    report = await store.reader.read({ kind: 'commit', id });
  } catch (error) {
    if (!validSubjectId('working-tree', ref) || store.path === undefined || !(error instanceof Error)
      || !('code' in error) || error.code !== 'ENOENT') throw error;
    report = await store.reader.read({ kind: 'working-tree', id: ref });
  }
  print(input.flag('files') ? fileMetrics(report, displayLanguages(distribution)) : report);
}

function review(input: Invocation, distribution?: Distribution): Promise<number> {
  const progress = lineProgress(line => process.stderr.write(line + '\n'));
  return timed(progress, () => reviewChange(input, progress, distribution));
}

async function reviewChange(input: Invocation, progress: CommandProgress, distribution?: Distribution): Promise<number> {
  const { directory, root } = await repositoryContext(input);
  const github = useGitHub(input);
  const range = parseRange(input.args[0]!);
  if (range && input.args.length > 1) throw new Error('Use BASE [HEAD] or BASE..[HEAD]');
  const base = range?.base ?? input.args[0]!;
  const head = range?.head ?? input.args[1] ?? 'HEAD';
  const revisions = await resolveReviewRevisions(root, base, head);
  if (head === 'HEAD' && !input.remote && (await gitText(root, ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=no'])).trim()) {
    process.stderr.write('Uncommitted changes are not reviewed; commit them first.\n');
  }
  const { config, configuration, file: profileFile, fromMergeBase } = await readReviewConfig(root, input, revisions.mergeBase, distribution);
  const imports = input.many('import');
  const { findings, licenseInputs = [], ...coverage } = await inspectionInputs(input, root, directory, config.imports);
  if (licenseInputs.length && imports.length) throw new Error('review compares both sides of a change; SBOM imports apply to full inspections only');
  if (licenseInputs.length) process.stderr.write('SBOM imports from the config are skipped: review compares both sides of a change.\n');
  if (findings.length && imports.length) throw new Error('review compares both sides of a change; scanner imports apply to full inspections only');
  if (findings.length) process.stderr.write('Scanner imports from the config are skipped: review compares both sides of a change.\n');
  const { plugins, ...profile } = config;
  const comparison = await reviewResolved({ directory: root, base, ...coverage, profileFromMergeBase: fromMergeBase,
    exclude: listOption(input, 'exclude', config.exclude), ignore: config.ignore, plugins, parsers: config.parsers, profile,
    profilePath: profileFile === undefined ? undefined : relative(root, profileFile).split(sep).join('/'),
    number: count(input.text('pull'), '--pull', 1) ?? (github ? await gitHubPullRequest() : undefined),
    minimumPercent: config.minCoverage, minimumLines: config.minLines, maxNewIssues: config.maxNewIssues }, revisions,
    { progress, threads: fileThreads(configuration, availableParallelism(), distribution) });
  const { report } = comparison;
  const htmlPath = input.text('html');
  if (htmlPath !== undefined) {
    const sources = resolveSourceLocator('auto', { remotes: await sourceRemotes(root), env: input.remote ? {} : process.env });
    await exportSite({ list: async () => [], read: async () => { throw new Error('A change export has no saved inspections'); } },
      await fileOption(input, root, directory, htmlPath, 'reports'), {
        repository: repositoryName(sources) ?? basename(root), sources: { provider: 'local', url: './sources/{revision}/{path}' },
        change: viewerChange(report, reviewReason(report), comparison.changes, comparison.coverage,
          { ...comparison.inspections, languages: displayLanguages(distribution) }),
      });
  }
  const markdown = pullReviewMarkdown(report, { github });
  if (github) await writeGitHubReview(report, markdown, await gitRoot(root));
  const markdownPath = input.text('markdown');
  if (markdownPath !== undefined) await writeFile(await fileOption(input, root, directory, markdownPath, 'reports'), markdown);
  print(report);
  const code = reviewExitCode(report);
  if (code !== 0) process.stderr.write(`${reviewReason(report)}\n`);
  return code;
}

function commitId(root: string, revision: string): Promise<string> {
  return validSubjectId('commit', revision) ? Promise.resolve(revision) : resolveGitCommit(root, revision);
}

function useGitHub(input: Invocation): boolean {
  const provider = input.text('ci') ?? 'none';
  if (provider !== 'none' && provider !== 'github') throw new Error('--ci must be github or none');
  return provider === 'github';
}

function announce(server: { url: string; close: () => void; label?: string }): void {
  // The first signal stops the server; a second one leaves at once, even while a request is still being built.
  let stopping = false;
  const stop = (code: number) => () => {
    if (stopping) process.exit(code);
    stopping = true;
    process.exitCode = code;
    server.close();
  };
  process.on('SIGINT', stop(130));
  process.on('SIGTERM', stop(143));
  // The address gets a line of its own, so a terminal never splits it at a wrap and can still detect it as a link.
  process.stderr.write(`Serving ${server.label ? diagnosticLine(server.label) : 'the report'}\n${server.url}\n`);
}

function print(value: unknown): void {
  process.stdout.write(JSON.stringify(value, null, 2) + '\n');
}

export async function runCli(explicit?: CliDistribution): Promise<void> {
  try {
    preferWasmBaseline();
    const selection = explicit ?? await installedDistribution();
    const { distribution, name } = selection;
    const packageUrl = new URL(distribution?.packageUrl ?? '../../../../package.json', import.meta.url);
    const manifest = JSON.parse(await readFile(packageUrl, 'utf8')) as { version: string };
    process.exitCode = await dispatch(commands(selection), process.argv.slice(2), `${manifest.version} ${name}`, analyzeAndView(distribution));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const lines = process.env.REPOMETRY_DEBUG === '1' ? message.trimEnd().split(/\r\n|\r|\n/) : [diagnosticLine(message)];
    process.stderr.write(lines.map(text => 'repometry: ' + text + '\n').join(''));
    process.exitCode = 1;
  }
}
