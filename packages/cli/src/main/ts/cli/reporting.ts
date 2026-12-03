import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { commitMetadataReader } from '../api/git/commit-metadata.js';
import { readLocalSources, sourceRemotes } from '../api/git/local-sources.js';
import type { Distribution } from '../compose/distribution.js';
import { defaultLanguages, languageRegistry } from '../compose/languages.js';
import { resolveSourceLocator } from '../compose/sources.js';
import { commitSummary, withCommitMetadata } from '@repometry/report/internal/json/projections/commit-summary.js';
import { exportSite, siteSummary } from '../report/html/site/export-site.js';
import { readExportedSummary, serveExportedSite } from '../report/html/site/exported-server.js';
import { serveSite } from '../report/html/site/local-server.js';
import { listPullReviews } from '@repometry/report/internal/json/store/pull-review-store.js';
import { readDisplayConfig } from './config.js';
import { configuredPath } from './config-path.js';
import { tryGitExport } from './git-export.js';
import type { Invocation } from './arguments.js';
import { findRepository, invocationDirectory, isDirectory, selectStore } from './store.js';
import type { Store } from './store.js';
import { lineProgress } from '@repometry/core/internal/model/progress.js';

const reporters = { html: '.repometry/report/html', json: '.repometry/report/summary.json' } as const;
export const reporterIds = Object.keys(reporters);

type Config = Awaited<ReturnType<typeof readDisplayConfig>>;

export function displayLanguages(distribution?: Distribution) {
  return distribution === undefined ? defaultLanguages : languageRegistry(distribution.bundled, distribution.parsers);
}

export async function outputReports(root: string, store: Store, input: Invocation, config: Config, distribution?: Distribution) {
  const typed = input.args.length > 0;
  const base = typed ? invocationDirectory(input) : root;
  const configured = config.reports.length ? config.reports : ['html'];
  const requested = typed ? input.args : configured;
  const requests = await Promise.all(requested.map(async spec => {
    const equal = spec.indexOf('=');
    const format = equal < 0 ? spec : spec.slice(0, equal);
    const path = equal < 0 ? undefined : spec.slice(equal + 1);
    if (!Object.hasOwn(reporters, format)) throw new Error(`Unknown reporter: ${format}. Choose ${reporterIds.join(', ')}.`);
    if (path === '') throw new Error('Expected an output path after FORMAT=');
    const name = format as keyof typeof reporters;
    const destination = typed && !input.remote ? resolve(path === undefined ? root : base, path ?? reporters[name])
      : await configuredPath(root, path ?? reporters[name], 'reports', input.remote);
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
    title: input.text('title') ?? basename(root), parallel: true, progress: lineProgress(line => process.stderr.write(line + '\n')) };
  for (const request of requests) {
    if (request.format === 'html') {
      const started = Date.now();
      options.progress.phase(`Exporting the HTML report to ${request.path}.`);
      await exportSite(store.reader, request.path, options);
      const seconds = (Date.now() - started) / 1000;
      if (seconds >= 3) process.stderr.write(`Exported the HTML report in ${seconds.toFixed(1)} s.\n`);
    }
    else {
      const rows = await store.reader.listSummaries?.() ?? (await store.reader.list()).filter(report => report.subject.kind === 'commit').map(commitSummary);
      const data = siteSummary(await withCommitMetadata(rows, readCommitMetadata), options);
      await writeSummary(request.path, data);
    }
  }
  return requests;
}

async function writeSummary(path: string, data: Buffer): Promise<void> {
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
    const prepared = await tryGitExport(root, storeOption.slice(4), port, input.text('title') ?? basename(root),
      repository && !input.remote ? () => readLocalSources(repository) : undefined);
    if (prepared) return { ...prepared, label: `${basename(root)} (exported Git report)` };
  }
  const store = await liveStore(root, target, storeOption, input, repository !== undefined);
  const [pulls, config] = await Promise.all([store.path ? listPullReviews(store.path) : [], readDisplayConfig(root, input, distribution)]);
  const local = repository ? readLocalSources(repository) : undefined;
  const source = input.remote ? resolveSourceLocator(config.source, { remotes: await sourceRemotes(root), env: {} })
    : local ? resolveSourceLocator('local', { remotes: [], env: {} }) : undefined;
  const server = await serveSite(store.reader, port, { languages: displayLanguages(distribution), title: input.text('title') ?? basename(root), components: config.components, pulls,
    branch: input.text('branch') ?? config.branch, readCommitMetadata: repository ? commitMetadataReader(repository) : undefined,
    sources: source, progress: lineProgress(line => process.stderr.write(line + '\n')) }, local);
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
