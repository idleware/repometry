import { diagnosticLine, partialReasons } from '@repometry/core/internal/model/diagnostic-text.js';
import { legalSummary } from '@repometry/core/internal/model/quality-summary.js';
import { statSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, relative, resolve, sep } from 'node:path';
import { firstParentRange, gitRoot, gitText, gitTreeFiles, resolveGitCommit } from '../api/git/git.js';
import { sourceRemotes } from '../api/git/local-sources.js';
import { isRepositoryUrl, parseRepositoryUrl, prefetchCommits, withCachedRepository } from '../api/git/remote-repository.js';
import { gitReportObjects } from '../api/git/git-reader.js';
import { cacheRoot, clearCaches } from '../api/cache/root.js';
import { gitHubPullRequest, writeGitHubReview } from '../api/gh/github.js';
import type { Distribution } from '../compose/distribution.js';
import { inspectWithOptions } from '../compose/inspect.js';
import { inspectionImports, inspectionKey, inspectionProfileKey } from '../compose/inspection-key.js';
import { savedImports } from '../compose/saved-imports.js';
import { detectMissingLanguages, missingLanguageNotice } from '../compose/language-discovery.js';
import type { MissingLanguagePlugin } from '../compose/language-discovery.js';
import { resolveReviewRevisions, reviewResolved, reviewExitCode, reviewReason } from '../compose/review.js';
import { effectivePlugins } from '../compose/plugin-list.js';
import { repositoryName, resolveSourceLocator } from '../compose/sources.js';
import { isRecord } from '@repometry/core/internal/model/plugin-data.js';
import { validSubjectId } from '@repometry/core/internal/model/report.js';
import type { Report } from '@repometry/core/internal/model/report.js';
import { isExcludedDirectory } from '@repometry/core/internal/model/snapshot.js';
import { sourceExclusionMatcher } from '@repometry/core/internal/profile/exclusions.js';
import { exportProjects } from '../report/html/site/projects.js';
import { viewerChange } from '@repometry/report/internal/json/projections/viewer-change.js';
import { exportSite } from '../report/html/site/export-site.js';
import { fileMetrics } from '@repometry/report/internal/json/projections/file-metrics.js';
import { pullReviewMarkdown } from '@repometry/report/internal/markdown/pull-review.js';
import { LocalReportStore } from '@repometry/report/internal/json/store/local-store.js';
import { LocalObjectStore } from '@repometry/report/internal/json/store/object-store.js';
import { checkStore } from '@repometry/report/internal/json/store/store-check.js';
import type { ReportReader } from '@repometry/report/internal/json/validation/report.js';
import { dispatch, flag, option } from './arguments.js';
import type { Command, Invocation, Shortcut } from './arguments.js';
import { configuredPath } from './config-path.js';
import { configFile, listOption, readConfig, readDisplayConfig, readInspectionConfig, readReviewConfig } from './config.js';
import { installedDistribution } from './distribution.js';
import type { CliDistribution } from './distribution.js';
import { analyzeCommits } from './range-jobs.js';
import { fileThreads, savedCommitConfig } from './range-inspection.js';
import { importerIds, readConfiguredInputs, readInputs } from './imports.js';
import { displayLanguages, outputReports, reporterIds, viewTarget } from './reporting.js';
import { parseRange } from './revisions.js';
import type { RevisionRange } from './revisions.js';
import { findRepository, invocationDirectory, selectStore, writableStore } from './store.js';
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
      run: input => runAnalysis(input, distribution),
    },
    show: {
      description: 'Print a saved report.', parameters: 'REVISION|DIGEST', min: 1, max: 1,
      options: { ...storageOptions, files: flag('Print file metrics.') }, run: input => show(input, distribution),
    },
    history: { description: 'List saved inspections.', options: storageOptions, async run(input) {
      const { store } = await context(input);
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
        const { root, store } = await context(input);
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
        const { directory, root, store } = await context(input);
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

async function repositoryContext(input: Invocation) {
  const directory = invocationDirectory(input);
  const repository = await findRepository(directory);
  return { directory, root: repository ?? directory, repository };
}

async function context(input: Invocation) {
  const { directory, root } = await repositoryContext(input);
  return { directory, root, store: selectStore(root, input.text('store'), directory) };
}

function runAnalysis(input: Invocation, distribution?: Distribution, emit = print): Promise<number> {
  const range = input.args[0] === undefined ? undefined : parseRange(input.args[0]);
  if (range) return analyzeRange(input, range, distribution, emit);
  if (input.text('concurrency') !== undefined) throw new Error('--concurrency requires a revision range');
  return analyze(input, distribution, emit);
}

function analyze(input: Invocation, distribution?: Distribution, emit = print): Promise<number> {
  const progress = lineProgress(line => process.stderr.write(line + '\n'));
  return timed(progress, () => analyzeCommit(input, progress, distribution, emit));
}

async function analyzeCommit(input: Invocation, progress: CommandProgress, distribution?: Distribution, emit = print): Promise<number> {
  const { directory, root, store } = await context(input);
  const output = writableStore(store);
  const workingTree = input.flag('working-tree');
  if (workingTree && input.args.length) throw new Error('Choose a revision or --working-tree');
  const skipSaved = input.flag('skip-saved');
  if (workingTree && skipSaved) throw new Error('--skip-saved applies to commits, not --working-tree');
  const { config, configuration } = await readInspectionConfig(root, input, distribution);
  const revision = input.args[0] ?? 'HEAD';
  const { findings, licenseInputs, ...coverage } = await inspectionInputs(input, root, directory, config.imports);
  const importRoot = input.text('import-root');
  if (importRoot && findings.length === 0) throw new Error('--import-root requires a scanner report');
  const findingRoot = importRoot ? await fileOption(input, root, directory, importRoot, 'imports') : undefined;
  const exclude = listOption(input, 'exclude', config.exclude);
  const imports = { ...coverage, licenseInputs, findingInputs: findings, findingRoot };
  const captured = workingTree ? undefined : await inspectionImports(root, imports);
  const commit = workingTree ? undefined : await resolveGitCommit(root, revision);
  const reader = new LocalReportStore(output);
  const saved = commit === undefined || (!skipSaved && captured !== undefined)
    ? undefined : await savedCommitConfig(reader, commit, captured === undefined);
  const profileKey = workingTree ? undefined : inspectionProfileKey(config, exclude);
  const priorImportKey = captured === undefined && typeof saved?.importKey === 'string' ? saved.importKey : undefined;
  const requestedKey = profileKey === undefined ? undefined : inspectionKey(profileKey, captured?.imports ?? priorImportKey);
  const skipped = skipSaved && saved !== undefined && saved.inspectionKey === requestedKey
    && (captured === undefined || !isRecord(saved.carriedImports));
  const carried = commit === undefined || skipped || captured !== undefined ? undefined : await savedImports(reader, commit, saved);
  const importKey = captured?.imports ?? carried?.key;
  const key = profileKey === undefined ? undefined : inspectionKey(profileKey, importKey);
  if (commit !== undefined && !skipped) {
    await prefetchCommits(root, [commit]);
    if (input.remote) process.stderr.write(`Analyzing ${commit.slice(0, 7)}.\n`);
  }
  const inventory = detectMissingLanguages(config.plugins);
  const report = skipped ? await store.reader.read({ kind: 'commit', id: commit! })
    : await inspectWithOptions({ directory, output, source: workingTree ? { workingTree: true } : { revision: commit! },
      ...imports, exclude, ignore: config.ignore, plugins: config.plugins, parsers: config.parsers },
      { inventory, progress, inspectionKey: key, importKey, carried, readImportBytes: captured?.readImportBytes, licenseEvidence: captured?.licenseEvidence,
        threads: fileThreads(configuration, availableParallelism(), distribution) });
  announceMissingLanguages(inventory.results());
  emit({ schema: 'urn:repometry:schema:analysis-result:1', ...inspectionSummary(report), ...(skipped ? { skipped: true } : {}),
    store: output });
  if (report.status !== 'partial') return 0;
  announceReasons(report.diagnostics);
  return 2;
}

function analyzeRange(input: Invocation, range: RevisionRange, distribution?: Distribution, emit = print): Promise<number> {
  const progress = lineProgress(line => process.stderr.write(line + '\n'));
  return timed(progress, () => analyzeCommitRange(input, range, progress, distribution, emit), ({ commits }) => ({ commits, summed: true }))
    .then(({ code }) => code);
}

async function analyzeCommitRange(input: Invocation, range: RevisionRange, progress: CommandProgress, distribution?: Distribution,
  emit = print): Promise<{ code: number; commits: number }> {
  const { directory, root, store } = await context(input);
  const output = writableStore(store);
  if (input.flag('working-tree')) throw new Error('Choose a range or --working-tree');
  if (input.many('import').length) throw new Error('--import describes one checkout and cannot be used with a range');
  if (input.text('import-root')) throw new Error('--import-root requires a scanner report');
  const concurrency = count(input.text('concurrency'), '--concurrency', 1);
  const { config, configuration } = await readInspectionConfig(root, input, distribution);
  if (config.imports.length) process.stderr.write('Imports from the config describe one checkout and are skipped for a range.\n');
  const { base, head, commits } = await firstParentRange(root, range.base, range.head);
  if (!commits.length) process.stderr.write(`No commits in ${range.base}..${range.head}.\n`);
  if (commits.length) process.stderr.write(base ? `Analyzing ${commits.length} commits.\n`
    : `${range.base} is before the first commit; analyzing all ${commits.length} commits.\n`);
  const exclude = listOption(input, 'exclude', config.exclude);
  const inspection = { directory, output, exclude, profileKey: inspectionProfileKey(config, exclude) };
  const { interrupted, missingLanguagePlugins, diagnostics, ...results } = await analyzeCommits(commits, {
    inspection, config, configuration,
    // Workers need the distribution module to recreate its executable plugins.
    concurrency: distribution !== undefined && distribution.moduleUrl === undefined ? 1 : concurrency,
    distribution,
    skipSaved: input.flag('skip-saved'), progress,
  });
  announceMissingLanguages(missingLanguagePlugins);
  emit({ schema: 'urn:repometry:schema:analyze-range:1', range: base ? `${base}..${head}` : head,
    ...results, store: output });
  announceReasons(diagnostics);
  const code = interrupted ? 130 : results.failed.length > 0 && results.failed.length === commits.length ? 1
    : results.failed.length || results.partial.length ? 2 : 0;
  return { commits: results.analyzed.length, code };
}

function announceReasons(diagnostics: Report['diagnostics']): void {
  for (const line of partialReasons(diagnostics)) process.stderr.write(line + '\n');
}

/** The configuration, and how a worker or thread loads the same plugins again. */
function announceMissingLanguages(hints: readonly MissingLanguagePlugin[]): void {
  for (const hint of hints) process.stderr.write(missingLanguageNotice(hint) + '\n');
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
  const { root, store } = await context(input);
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
        change: viewerChange(report, reviewReason(report), comparison.changes, comparison.coverage),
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

function inspectionInputs(input: Invocation, root: string, directory: string, configured: readonly string[]) {
  const imports = input.many('import');
  if (imports.length && !input.remote) return readInputs(directory, imports);
  return readConfiguredInputs(root, imports.length ? imports : configured, input.remote);
}

function fileOption(input: Invocation, root: string, directory: string, file: string, kind: 'imports' | 'reports') {
  if (!input.remote) return resolve(directory, file);
  if (kind === 'imports' && resolve(root, file) === root) return root;
  return configuredPath(root, file, kind, true);
}

function commitId(root: string, revision: string): Promise<string> {
  return validSubjectId('commit', revision) ? Promise.resolve(revision) : resolveGitCommit(root, revision);
}

function useGitHub(input: Invocation): boolean {
  const provider = input.text('ci') ?? 'none';
  if (provider !== 'none' && provider !== 'github') throw new Error('--ci must be github or none');
  return provider === 'github';
}

function count(value: string | undefined, name: string, minimum = 0): number | undefined {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < minimum) throw new Error(`${name} must be an integer of at least ${minimum}`);
  return number;
}

function port(value: string): number {
  const number = count(value, '--port')!;
  if (number > 65535) throw new Error('--port must be an integer from 0 to 65535');
  return number;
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

function inspectionSummary(report: Report) {
  const legal = legalSummary(report);
  return { subject: report.subject, generatedAt: report.generatedAt, status: report.status, scope: report.scope,
    measurements: report.measurements.length, diagnostics: report.diagnostics.length, ...(legal === undefined ? {} : { legal }) };
}

function print(value: unknown): void {
  process.stdout.write(JSON.stringify(value, null, 2) + '\n');
}

export async function runCli(explicit?: CliDistribution): Promise<void> {
  try {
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
