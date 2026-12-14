import { randomUUID } from 'node:crypto';
import { cacheRoot } from '@repometry/core/internal/model/cache-root.js';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { repositoryPath } from '../api/import/repository-path.js';
import { resolveGitCommit } from '../api/git/git.js';
import { codeQuality, commitSummary, withCommitMetadata } from '@repometry/report/internal/projections.js';
import { commitMetadataReader } from '../api/git/commit-metadata.js';
import { sourceRemotes } from '../api/git/local-sources.js';
import type { Distribution } from '../compose/distribution.js';
import { defaultLanguages, languageRegistry } from '../compose/languages.js';
import { repositoryName, resolveSourceLocator } from '../compose/sources.js';
import { exportSite, siteSummary } from '@repometry/report/internal/site.js';
import type { readDisplayConfig } from './config.js';
import { configuredPath } from './config-path.js';
import type { CommandProgress } from '@repometry/core/internal/model/progress.js';
import type { Invocation } from './arguments.js';
import { findRepository, invocationDirectory } from './store.js';
import type { Store } from './store.js';
import { lineProgress, timed } from '@repometry/core/internal/model/progress.js';

const reporters = {
  html: '.repometry/report/html', json: '.repometry/report/summary.json', codequality: '.repometry/report/gl-code-quality.json',
} as const;
export const reporterIds = Object.keys(reporters);

type Config = Awaited<ReturnType<typeof readDisplayConfig>>;

export function displayLanguages(distribution?: Distribution) {
  return distribution === undefined ? defaultLanguages : languageRegistry(distribution.bundled, distribution.parsers);
}

export function outputReports(root: string, store: Store, input: Invocation, config: Config, distribution?: Distribution) {
  const progress = lineProgress(line => process.stderr.write(line + '\n'));
  return timed(progress, () => renderReports({ root, store, input, config, distribution, progress }));
}

async function renderReports({ root, store, input, config, distribution, progress }: {
  readonly root: string;
  readonly store: Store;
  readonly input: Invocation;
  readonly config: Config;
  readonly distribution?: Distribution;
  readonly progress: CommandProgress;
}) {
  const requests = await reportRequests(root, input, config.reports);
  const repository = await findRepository(root);
  const readCommitMetadata = repository === undefined ? undefined : commitMetadataReader(repository);
  const sourceOption = input.text('source') ?? config.source;
  const sources = resolveSourceLocator(sourceOption, { remotes: await sourceRemotes(root), env: input.remote ? {} : process.env });
  const options = { languages: displayLanguages(distribution), sources,
    components: config.components, readCommitMetadata, branch: input.text('branch') ?? config.branch,
    title: input.text('title'), repository: repositoryName(sources) ?? basename(root), parallel: true, cache: cacheRoot(), progress };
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

async function reportRequests(root: string, input: Invocation, configuredReports: readonly string[]) {
  const typed = input.args.length > 0;
  const base = typed ? invocationDirectory(input) : root;
  const configured = configuredReports.length ? configuredReports : ['html'];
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
    const fallback = reporters[name];
    const destination = typed && !input.remote ? resolve(path === undefined ? root : base, path ?? fallback)
      : await configuredPath(root, path ?? fallback, 'reports', input.remote);
    if (remoteConfig && repositoryPath(reportRoot, destination) === null) {
      throw new Error('Remote configuration must write reports inside .repometry/report. Use --config or an explicit output to choose another path.');
    }
    return { format: name, path: destination };
  }));
  if (new Set(requests.map(request => request.path)).size !== requests.length) throw new Error('Each report requires a separate output');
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
