import { type CommitSummary } from '../../json/wire/summary-model.js';
import { type InspectionAsset } from '../../json/wire/inspection-details-model.js';
import { type ViewerSummary, encodeViewerSummary, summaryBlockSize } from '../../json/wire/viewer-summary.js';
import { InspectionPathCollector } from '../../json/wire/inspection-path-index.js';
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exportStaging } from './export-workspace.js';
import { gunzipSync } from 'node:zlib';
import { inspectionDetails } from '../../json/projections/inspection-details.js';
import {
  commitSummary, orderSummaries, repositorySummary, withCommitMetadata,
} from '../../json/projections/commit-summary.js';
import { comparePaths, digest } from '@repometry/core/internal/model/snapshot.js';
import {
  type Report, type ReportReader, reportRevision,
} from '../../json/validation/report.js';
import { hasCode } from '../../json/store/directory.js';
import { badges } from './badges.js';
import { ExportReceipt } from './projection-cache.js';
import { writePages } from './inspection-pages.js';
import type { WriteViewerAsset } from './inspection-assets.js';
import { exportChanged, prepareLocalSite, projectInspection } from './local-site-projections.js';
import type { SiteOptions } from './local-site-projections.js';
import { versionAssets } from './asset-versions.js';
import { appDirectory, readBrowserScript, resourceDirectory } from './viewer-assets.js';
import { exportManifest, exportManifestName, readExportDestination } from './export-destination.js';

export type { SiteOptions } from './local-site-projections.js';

const wireDirectory = new URL('../../json/wire/', import.meta.url);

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

export async function viewerAssets(rows: readonly CommitSummary[], { title, repository = '', change }: SiteOptions) {
  const files = new Map<string, Buffer>(await Promise.all((await listViewerAssets()).map(async ([name, source]) => {
    if (!name.endsWith('.js')) return [name, await readFile(source)] as const;
    const script = await readBrowserScript(source);
    // The published viewer keeps its existing flat URLs for static hosts and open tabs.
    const contents = source.href.startsWith(appDirectory.href)
      ? script.replace(/(\b(?:from|import)\s*['"]|\bimport\(\s*['"])\.\.\/\.\.\/json\/wire\//g, '$1./')
      : script;
    return [name, Buffer.from(contents)] as const;
  })));
  const index = files.get('index.html')!.toString('utf8')
    .replace('name="repometry-project" content=""', () => `name="repometry-project" content="${escapeAttribute(title ?? repository)}"`
      + (title === undefined ? ' data-repository' : ''));
  files.set('index.html', Buffer.from(change ? index.replace('name="repometry-view" content="private"', 'name="repometry-view" content="change"') : index));
  writeBadges(files, rows[0]);
  return files;
}

function writeBadges(files: Map<string, Buffer>, latest: CommitSummary | undefined): void {
  for (const [name, data] of badges(latest, latest?.quality, latest?.counts?.security)) files.set(name, data);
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

async function* readInspections(rows: readonly CommitSummary[], options: SiteOptions, read: (sha: string) => Promise<Report>,
  write: WriteViewerAsset, readAdvisory?: ReportReader['readAdvisory']): AsyncIterable<InspectionAsset> {
  for (const row of rows) {
    const report = await read(row.sha);
    if (reportRevision(report) !== row.revision) throw exportChanged(row.sha);
    yield await projectInspection(report, options, write, readAdvisory);
  }
}

function siteRows(rows: readonly CommitSummary[], { components }: SiteOptions,
  inspectionPath?: (row: CommitSummary) => string | undefined): CommitSummary[] {
  const ordered = orderSummaries(rows);
  return ordered.map((current, index): CommitSummary => {
    const { counts, detail, revision, profileDigest, profileBoundary, subject, author, tags, ...row } = current;
    const previous = ordered[index + 1];
    const boundary = !previous ? undefined : !profileDigest || !previous.profileDigest ? 'unavailable'
      : profileDigest === previous.profileDigest ? undefined : 'changed';
    return {
      ...row, subject, author: author && { name: author.name }, tags,
      detail: inspectionPath?.(current),
      counts: counts && { ...counts, componentCount: components?.length ?? 0 },
      ...(boundary === undefined ? {} : { profileBoundary: boundary }),
    };
  });
}

function siteIndex(commits: readonly CommitSummary[], { sources, branch, change }: SiteOptions): ViewerSummary {
  const summary = repositorySummary(commits);
  return { ...summary, ...(branch === undefined ? {} : { source: { branch } }), ...(sources ? { sources } : {}), ...(change ? { change } : {}) };
}

const packedSummary = (data: ViewerSummary): Buffer => Buffer.from(JSON.stringify(encodeViewerSummary(data)) + '\n');

export function siteSummary(rows: readonly CommitSummary[], options: SiteOptions,
  inspectionPath?: (row: CommitSummary) => string | undefined): Buffer {
  return Buffer.from(JSON.stringify(siteIndex(siteRows(rows, options, inspectionPath), options)) + '\n');
}

export async function writeSiteHistory(rows: readonly CommitSummary[], options: SiteOptions,
  inspectionPath: (row: CommitSummary) => string | undefined, write: WriteViewerAsset): Promise<Buffer> {
  const commits = siteRows(rows, options, inspectionPath);
  const blockCount = Math.max(0, Math.floor(commits.length / summaryBlockSize) - 1);
  const recent = commits.length - blockCount * summaryBlockSize;
  const blocks: string[] = [];
  for (let at = recent; at < commits.length; at += summaryBlockSize) {
    const bytes = packedSummary(repositorySummary(commits.slice(at, at + summaryBlockSize)));
    const path = `history/${digest(bytes)}.json`;
    await write(path, bytes);
    blocks.push(path);
  }
  const summary = siteIndex(commits.slice(0, recent), options);
  return packedSummary(blocks.length ? { ...summary, blocks } : summary);
}

export async function exportSite(reader: ReportReader, destination: string, options: SiteOptions = {}): Promise<void> {
  const session = reader.subjects === undefined ? undefined : reader.exportReader?.();
  const collected = session === undefined ? await collectSite(commitReports(reader), options) : undefined;
  const files = await viewerAssets(collected?.rows ?? [], options);
  await mkdir(destination, { recursive: true, mode: 0o755 });
  const directory = await lstat(destination);
  if (!directory.isDirectory()) throw new Error('The viewer destination must be a directory');
  const previous = await readExportDestination(destination, files);
  const staging = await exportStaging(destination, directory.dev);
  try {
    const requiredDirectories = new Set<string>();
    const staged = new Set<string>();
    const stage = async (name: string, bytes: Buffer) => {
      if (staged.has(name)) return;
      const slash = name.indexOf('/');
      if (slash >= 0) {
        const directory = name.slice(0, slash);
        if (!requiredDirectories.has(directory)) {
          await mkdir(join(staging, directory), { recursive: true });
          requiredDirectories.add(directory);
        }
      }
      await writeFile(join(staging, name), bytes, { mode: 0o644 });
      staged.add(name);
    };
    const indexed = session === undefined ? { ...collected!, inspections: readInspections(collected!.rows, options,
      id => reader.read({ kind: 'commit', id }), stage, reader.readAdvisory?.bind(reader)), drafts: undefined, receipt: undefined }
      : await prepareLocalSite(reader, session, options, {
        staging,
        write: stage,
        registerPrepared(names) {
          for (const name of names) {
            staged.add(name);
            requiredDirectories.add(name.slice(0, name.indexOf('/')));
          }
        },
      });
    const { rows, pathIndex, inspections, drafts, receipt } = indexed;
    const savedExport = receipt && new ExportReceipt(receipt.cache, destination,
      digest(JSON.stringify([receipt.inputs, [...files].map(([name, bytes]) => [name, digest(bytes)])])));
    if (savedExport && await savedExport.current(previous.files)) {
      await receipt.verify();
      return;
    }
    if (session !== undefined) writeBadges(files, rows[0]);
    const details = await writePages(pathIndex, inspections, drafts, stage, (name, content) =>
      staged.has(name) || previous.files.has(name) && existingPageMatches(join(destination, name), content));
    files.set('summary.json', await writeSiteHistory(rows, options, row => details.get(row.sha), async (name, bytes) => {
      const existing = previous.files.has(name) ? await readFile(join(destination, name)).catch(() => undefined) : undefined;
      if (existing && bytes.equals(existing)) return;
      await stage(name, bytes);
    }));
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
    const dataAssets = [...staged].filter(name => !afterDependencies.includes(name));
    for (let start = 0; start < dataAssets.length; start += 24) {
      const results = await Promise.allSettled(dataAssets.slice(start, start + 24).map(install));
      const failed = results.find(result => result.status === 'rejected');
      if (failed !== undefined) throw failed.reason;
    }
    for (const name of afterDependencies) await install(name);
    for (const name of retired) await rm(join(destination, name), { force: true });
    await install(exportManifestName);
    await savedExport?.record(new Set([...current, exportManifestName]));
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function existingPageMatches(path: string, content: Buffer): Promise<boolean> {
  const compressed = await readFile(path).catch((error: unknown) => {
    if (!hasCode(error, 'ENOENT')) throw error;
    return undefined;
  });
  if (!compressed) return false;
  try {
    return gunzipSync(compressed, { maxOutputLength: content.length }).equals(content);
  } catch {
    return false;
  }
}

function escapeAttribute(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
