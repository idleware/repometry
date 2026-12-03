import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, relative, resolve } from 'node:path';
import { repositoryPath } from '../api/import/repository-path.js';
import { resolveGitCommit } from '../api/git/git.js';
import { codeQuality } from '@repometry/report/internal/json/projections/code-quality.js';
import { commitMetadataReader } from '../api/git/commit-metadata.js';
import { readLocalSources, sourceRemotes } from '../api/git/local-sources.js';
import type { Distribution } from '../compose/distribution.js';
import { defaultLanguages, languageRegistry } from '../compose/languages.js';
import { repositoryName, resolveSourceLocator } from '../compose/sources.js';
import { commitSummary, withCommitMetadata } from '@repometry/report/internal/json/projections/commit-summary.js';
import { exportSite, siteSummary } from '../report/html/site/export-site.js';
import { readExportedSummary, serveExportedSite } from '../report/html/site/exported-server.js';
import { serveSite } from '../report/html/site/local-server.js';
import { listPullReviews } from '@repometry/report/internal/json/store/pull-review-store.js';
import { readDisplayConfig } from './config.js';
import { configuredPath } from './config-path.js';
import { tryGitExport } from './git-export.js';
import type { CommandProgress } from '@repometry/core/internal/model/progress.js';
import type { Invocation } from './arguments.js';
import { findRepository, invocationDirectory, isDirectory, selectStore } from './store.js';
import type { Store } from './store.js';
import { lineProgress, timed } from '@repometry/core/internal/model/progress.js';

const reporters = {
  html: '.repometry/report/html', json: '.repometry/report/summary.json', codequality: 'gl-code-quality.json',
} as const;
export const reporterIds = Object.keys(reporters);

type Config = Awaited<ReturnType<typeof readDisplayConfig>>;

export function displayLanguages(distribution?: Distribution) {
  return distribution === undefined ? defaultLanguages : languageRegistry(distribution.bundled, distribution.parsers);
}

export function outputReports(root: string, store: Store, input: Invocation, config: Config, distribution?: Distribution) {
  const progress = lineProgress(line => process.stderr.write(line + '\n'));
  return timed(progress, () => renderReports(root, store, input, config, distribution, progress));
}

async function renderReports(root: string, store: Store, input: Invocation, config: Config, distribution: Distribution | undefined,
  progress: CommandProgress) {
  const typed = input.args.length > 0;
  const base = typed ? invocationDirectory(input) : root;
  const configured = config.reports.length ? config.reports : ['html'];
  const requested = typed ? input.args : configured;
  const remoteConfig = input.remote && !typed && input.text('config') === undefined;
  const reportRoot = resolve(root, '.repometry', 'report');
  const requests = await Promise.all(requested.map(async spec => {
    const equal = spec.indexOf('=');
    const format = equal < 0 ? spec : spec.slice(0, equal);
    const path = equal < 0 ? undefined : spec.slice(equal + 1);
    if (!Object.hasOwn(reporters, format)) throw new Error(`Unknown reporter: ${format}. Choose ${reporterIds.join(', ')}.`);
    if (path === '') throw new Error('Expected an output path after FORMAT=');
    const name = format as keyof typeof reporters;
    const fallback = remoteConfig && name === 'codequality' ? relative(root, resolve(reportRoot, reporters[name])) : reporters[name];
    const destination = typed && !input.remote ? resolve(path === undefined ? root : base, path ?? fallback)
      : await configuredPath(root, path ?? fallback, 'reports', input.remote);
    if (remoteConfig && repositoryPath(reportRoot, destination) === null) {
      throw new Error('Remote configuration must write reports inside .repometry/report. Use --config or an explicit output to choose another path.');
    }
    return { format: name, path: destination };
  }));
  if (new Set(requests.map(request => request.path)).size !== requests.length) throw new Error('Each report requires a separate output');
  const repository = await findRepository(root);
  const readCommitMetadata = repository === undefined ? undefined : commitMetadataReader(repository);
  const sourceOption = input.text('source') ?? config.source;
  const sources = resolveSourceLocator(sourceOption, { remotes: await sourceRemotes(root), env: input.remote ? {} : process.env });
  const pulls = store.path ? await listPullReviews(store.path) : [];
  const options = { languages: displayLanguages(distribution), sources,
    components: config.components, pulls, readCommitMetadata, branch: input.text('branch') ?? config.branch,
    title: input.text('title'), repository: repositoryName(sources) ?? basename(root), parallel: true, progress };
  for (const request of requests) {
    if (request.format === 'html') {
      progress.phase(`Exporting the HTML report to ${request.path}.`);
      await exportSite(store.reader, request.path, options);
    }
    else if (request.format === 'codequality') {
      const sha = repository === undefined ? (await store.reader.listSummaries?.())?.[0]?.sha : await resolveGitCommit(repository, 'HEAD');
      if (sha === undefined) throw new Error('No saved commit inspection. Run repometry analyze first.');
      const report = await store.reader.read({ kind: 'commit', id: sha });
      await writeReport(request.path, Buffer.from(JSON.stringify(codeQuality(report.findings ?? [])) + '\n'));
    }
    else {
      const rows = await store.reader.listSummaries?.() ?? (await store.reader.list()).filter(report => report.subject.kind === 'commit').map(commitSummary);
      const data = siteSummary(await withCommitMetadata(rows, readCommitMetadata), options);
      await writeReport(request.path, data);
    }
  }
  return requests;
}

async function writeReport(path: string, data: Buffer): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, data, { mode: 0o644, flag: 'wx' });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function viewTarget(input: Invocation, port: number, distribution?: Distribution) {
  const target = input.directory ?? resolve(input.args[0] ?? '.');
  const storeOption = input.text('store');
  const exported = input.directory === undefined && storeOption === undefined ? await readExportedSummary(target) : undefined;
  const repository = await findRepository(target);
  if (exported) {
    const local = exported.sources?.provider === 'local' && repository ? readLocalSources(repository) : undefined;
    return { ...await serveExportedSite(target, port, local), label: target + ' (exported report)' };
  }
  const root = repository ?? target;
  if (storeOption?.startsWith('git:') && storeOption.length > 4) {
    const prepared = await tryGitExport(root, storeOption.slice(4), port, input.text('title'),
      repository && !input.remote ? () => readLocalSources(repository) : undefined);
    if (prepared) return { ...prepared, label: `${basename(root)} (exported Git report)` };
  }
  const store = await liveStore(root, target, storeOption, input, repository !== undefined);
  const [pulls, config] = await Promise.all([store.path ? listPullReviews(store.path) : [], readDisplayConfig(root, input, distribution)]);
  const local = repository ? readLocalSources(repository) : undefined;
  const sourceOption = input.text('source') ?? (input.remote ? config.source : local ? 'local' : 'none');
  const context = { remotes: await sourceRemotes(root), env: input.remote ? {} : process.env };
  const source = resolveSourceLocator(sourceOption, context);
  // Sources read from the local clone name no repository; its remote does.
  const name = repositoryName(source?.provider === 'local' ? resolveSourceLocator('auto', context) : source) ?? basename(root);
  const progress = lineProgress(line => process.stderr.write(line + '\n'));
  const server = await timed(progress, () => serveSite(store.reader, port, { languages: displayLanguages(distribution), title: input.text('title'), repository: name, components: config.components, pulls,
    branch: input.text('branch') ?? config.branch, readCommitMetadata: repository ? commitMetadataReader(repository) : undefined,
    sources: source, progress }, local));
  return { ...server, label: `${basename(root)} (live from ${store.path ?? storeOption})` };
}

async function liveStore(root: string, target: string, storeOption: string | undefined, input: Invocation, inRepository: boolean) {
  const data = resolve(target, 'data');
  const dataStore = input.directory === undefined && basename(target) === '.repometry' && await isDirectory(data);
  const directStore = input.directory === undefined && await isDirectory(resolve(target, 'commits'));
  if (!inRepository && !dataStore && !directStore && storeOption === undefined) {
    throw new Error(`No report at ${target}: expected a repository, a .repometry folder or an exported report`);
  }
  const store = selectStore(root, storeOption ?? (dataStore ? data : directStore ? target : undefined), invocationDirectory(input));
  if ((await store.reader.listSummaries?.() ?? []).length === 0) throw new Error(`No saved inspections in ${store.path ?? storeOption}. Run repometry analyze first.`);
  return store;
}
