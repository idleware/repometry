import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { inspectionAsset, inspectionDetails } from '../../json/projections/inspection-details.js';
import { commitSummary, orderSummaries, repositorySummary, withCommitMetadata } from '../../json/projections/commit-summary.js';
import type { ReadCommitMetadata } from '../../json/projections/commit-summary.js';
import type { CommitSummary, SourceLocator } from '../../json/wire/summary-model.js';
import { comparePaths } from '@repometry/core/internal/model/snapshot.js';
import type { Report, ReportReader } from '../../json/validation/report.js';
import { reportRevision } from '../../json/validation/report.js';
import { hasCode } from '../../json/store/directory.js';
import { pullReviewsSchema } from '../../json/wire/pull-review-model.js';
import type { PullReview } from '../../json/wire/pull-review-model.js';
import type { InspectionOptions } from '../../json/projections/inspection-details.js';
import { badges } from './badges.js';
import { loadDependencyAsset } from './dependency-assets.js';
import { InspectionPathCollector } from '../../json/wire/inspection-path-index.js';
import { writeInspectionFiles } from './inspection-assets.js';
import { shareInspectionStrings } from './inspection-string-table.js';
import type { InspectionAssetStorage } from './inspection-string-table.js';
import { encodeViewerSummary } from '../../json/wire/viewer-summary.js';
import { versionAssets } from './asset-versions.js';
import { exportManifest, exportManifestName, readExportDestination } from './export-destination.js';

const appDirectory = new URL('../app/', import.meta.url);
const wireDirectory = new URL('../../json/wire/', import.meta.url);
const resourceDirectory = new URL('../../../../resources/viewer/', import.meta.url);

async function listViewerAssets() {
  const groups = await Promise.all([
    listAssets(appDirectory, name => name.endsWith('.js')),
    listAssets(wireDirectory, name => name.endsWith('.js')),
    listAssets(resourceDirectory, name => name.endsWith('.css') || name === 'index.html'),
  ]);
  const assets = groups.flat().sort(([left], [right]) => comparePaths(left, right));
  if (new Set(assets.map(([name]) => name)).size !== assets.length) {
    throw new Error('The build contains duplicate viewer asset names');
  }
  return assets;
}

async function listAssets(directory: URL, include: (name: string) => boolean) {
  const entries = await readdir(directory, { withFileTypes: true });
  return entries.filter(entry => entry.isFile() && include(entry.name))
    .map(({ name }) => [name, new URL(encodeURIComponent(name), directory)] as const);
}

export interface SiteOptions extends InspectionOptions {
  readonly title?: string;
  readonly pulls?: readonly PullReview[];
  readonly sources?: SourceLocator;
  readonly branch?: string;
  readonly readCommitMetadata?: ReadCommitMetadata;
}

export async function viewerAssets(rows: readonly CommitSummary[], { title = '', pulls = [] }: SiteOptions) {
  const files = new Map<string, Buffer>(await Promise.all((await listViewerAssets()).map(async ([name, source]) => {
    const bytes = await readFile(source);
    // The published viewer keeps its existing flat URLs for static hosts and open tabs.
    const contents = source.href.startsWith(appDirectory.href)
      ? Buffer.from(bytes.toString('utf8').replace(/(\b(?:from|import)\s*['"]|\bimport\(\s*['"])\.\.\/\.\.\/json\/wire\//g, '$1./'))
      : bytes;
    return [name, contents] as const;
  })));
  const index = files.get('index.html')!.toString('utf8')
    .replace('name="repometry-project" content=""', () => `name="repometry-project" content="${escapeAttribute(title)}"`);
  files.set('index.html', Buffer.from(index));
  const latest = rows[0];
  for (const [name, data] of badges(latest, latest?.quality, latest?.counts?.security)) files.set(name, data);
  files.set('pulls.json', Buffer.from(`${JSON.stringify({ schema: pullReviewsSchema, reviews: pulls })}\n`));
  return files;
}

export async function siteFiles(reports: readonly Report[], options: SiteOptions = {},
  readAdvisory?: ReportReader['readAdvisory']): Promise<Map<string, Buffer>> {
  const commits = reports.filter(report => report.subject.kind === 'commit');
  const byId = new Map(commits.map(report => [report.subject.id, report]));
  const { rows, pathIndex } = await collectSite(commits, options);
  const files = await viewerAssets(rows, options);
  const details = await siteDetails(rows, pathIndex, options, async sha => byId.get(sha)!, {
    write(name, bytes) { files.set(name, bytes); },
    read: name => files.get(name)!,
    remove(name) { files.delete(name); },
  }, readAdvisory);
  files.set('summary.json', siteSummary(rows, options, row => details.get(row.sha), 'html'));
  return versionAssets(files);
}

async function* commitReports(reader: ReportReader): AsyncIterable<Report> {
  if (reader.subjects === undefined) {
    for (const report of await reader.list()) if (report.subject.kind === 'commit') yield report;
    return;
  }
  for (const subject of await reader.subjects()) {
    if (subject.kind !== 'commit') continue;
    try {
      yield await reader.read(subject);
    } catch (error) {
      // A local writer can create a subject folder before publishing the report file.
      if (!hasCode(error, 'ENOENT')) throw error;
    }
  }
}

async function collectSite(reports: Iterable<Report> | AsyncIterable<Report>, options: SiteOptions) {
  const summaries: CommitSummary[] = [];
  const paths = new InspectionPathCollector();
  for await (const report of reports) {
    summaries.push(commitSummary(report));
    paths.add(inspectionDetails(report, options));
  }
  return { rows: orderSummaries(await withCommitMetadata(summaries, options.readCommitMetadata)), pathIndex: paths.text() };
}

async function siteDetails(rows: readonly CommitSummary[], pathIndex: string, options: SiteOptions,
  read: (sha: string) => Promise<Report>, storage: InspectionAssetStorage, readAdvisory?: ReportReader['readAdvisory']) {
  async function* inspections() {
    for (const row of rows) {
      const report = await read(row.sha);
      if (reportRevision(report) !== row.revision) throw new Error(`Inspection changed during export: ${row.sha}. Retry the export.`);
      const dependencies = await loadDependencyAsset(report, readAdvisory);
      for (const [name, bytes] of dependencies?.files ?? []) await storage.write(name, bytes);
      yield inspectionAsset(report, options, dependencies?.path);
    }
  }
  let detailBytes = 0;
  const refs = await writeInspectionFiles(pathIndex, inspections(), async (name, bytes) => {
    detailBytes += bytes.length;
    await storage.write(name, bytes);
  });
  return shareInspectionStrings(refs, detailBytes, storage);
}

export function siteSummary(rows: readonly CommitSummary[], { components, pulls = [], sources, branch }: SiteOptions,
  inspectionPath?: (row: CommitSummary) => string | undefined, format: 'json' | 'html' | 'live' = 'json'): Buffer {
  const ordered = orderSummaries(rows);
  const commits = ordered.map((current, index): CommitSummary => {
    const { counts, detail, revision, profileDigest, profileBoundary, subject, author, tags, ...row } = current;
    const previous = ordered[index + 1];
    const boundary = !previous ? undefined : !profileDigest || !previous.profileDigest ? 'unavailable'
      : profileDigest === previous.profileDigest ? undefined : 'changed';
    return {
      ...row, subject, author: author && format !== 'live' ? { name: author.name } : author, tags,
      detail: inspectionPath?.(current),
      counts: counts && { ...counts, componentCount: components?.length ?? 0 },
      ...(boundary === undefined ? {} : { profileBoundary: boundary }),
    };
  });
  const summary = repositorySummary(commits, pulls.length, true);
  const data = { ...summary, ...(branch === undefined ? {} : { source: { branch } }), ...(sources ? { sources } : {}) };
  return Buffer.from(JSON.stringify(format === 'html' ? encodeViewerSummary(data) : data) + '\n');
}

export async function exportSite(reader: ReportReader, destination: string, options: SiteOptions = {}): Promise<void> {
  const { rows, pathIndex } = await collectSite(commitReports(reader), options);
  const files = await viewerAssets(rows, options);
  await mkdir(destination, { recursive: true, mode: 0o755 });
  if (!(await lstat(destination)).isDirectory()) throw new Error('The viewer destination must be a directory');
  const previous = await readExportDestination(destination, files);

  const staging = join(destination, `.export-${randomUUID()}`);
  await mkdir(staging);
  try {
    const requiredDirectories = new Set<string>();
    const staged = new Set<string>();
    const stage = async (name: string, bytes: Buffer) => {
      if (staged.has(name)) return;
      const slash = name.indexOf('/');
      if (slash >= 0) {
        const directory = name.slice(0, slash);
        if (!requiredDirectories.has(directory)) {
          await mkdir(join(staging, directory));
          requiredDirectories.add(directory);
        }
      }
      await writeFile(join(staging, name), bytes, { mode: 0o644 });
      staged.add(name);
    };
    const details = await siteDetails(rows, pathIndex, options, id => reader.read({ kind: 'commit', id }), {
      write: stage,
      read: name => readFile(join(staging, name)),
      async remove(name) {
        await rm(join(staging, name));
        staged.delete(name);
      },
    }, reader.readAdvisory?.bind(reader));
    files.set('summary.json', siteSummary(rows, options, row => details.get(row.sha), 'html'));
    for (const [name, bytes] of versionAssets(files)) await stage(name, bytes);
    const retired = [...previous.files].filter(name => !name.includes('/') && name !== exportManifestName && !staged.has(name));
    // Keep content-addressed data available to tabs that opened an earlier summary.
    const retained = [...previous.files].filter(name => name.includes('/'));
    const current = [...retained, ...staged];
    const install = (name: string) => rename(join(staging, name), join(destination, name));
    await writeFile(join(staging, exportManifestName), exportManifest(current), { mode: 0o644 });
    if (previous.files.size && (retired.length || current.some(name => !previous.files.has(name)))) {
      // A retry can recognise both sets of assets after an interrupted replacement.
      const interim = join(staging, 'interim-export-files.json');
      await writeFile(interim, exportManifest([...previous.files, ...current]), { mode: 0o644 });
      await rename(interim, join(destination, exportManifestName));
    }
    const afterDependencies = ['viewer.js', 'summary.json', 'index.html'];
    for (const directory of requiredDirectories) {
      if (!previous.directories.has(directory)) await mkdir(join(destination, directory));
    }
    for (const name of staged) {
      if (!afterDependencies.includes(name)) await install(name);
    }
    for (const name of afterDependencies) await install(name);
    for (const name of retired) await rm(join(destination, name), { force: true });
    await install(exportManifestName);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

function escapeAttribute(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
