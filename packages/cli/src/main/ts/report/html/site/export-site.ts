import type { ViewerChange } from '@repometry/report/internal/json/wire/change-model.js';
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exportStaging } from './export-workspace.js';
import { deserialize, serialize } from 'node:v8';
import { gunzipSync } from 'node:zlib';
import { inspectionAsset, inspectionDetails } from '@repometry/report/internal/json/projections/inspection-details.js';
import { commitSummary, orderSummaries, projectCommitSummary, repositorySummary, withCommitMetadata } from '@repometry/report/internal/json/projections/commit-summary.js';
import type { ReadCommitMetadata } from '@repometry/report/internal/json/projections/commit-summary.js';
import type { CommitSummary, SourceLocator } from '@repometry/report/internal/json/wire/summary-model.js';
import type { InspectionAsset } from '@repometry/report/internal/json/wire/inspection-details-model.js';
import { metricProjection } from '@repometry/report/internal/json/projections/metric-values.js';
import { comparePaths, digest } from '@repometry/core/internal/model/snapshot.js';
import type { ExportReportReader, Report, ReportReader } from '@repometry/report/internal/json/validation/report.js';
import { reportRevision } from '@repometry/report/internal/json/validation/report.js';
import { hasCode } from '@repometry/report/internal/json/store/directory.js';
import type { InspectionOptions } from '@repometry/report/internal/json/projections/inspection-details.js';
import { badges } from './badges.js';
import { loadDependencyAsset } from './dependency-assets.js';
import { InspectionPathCollector, InspectionPaths } from '@repometry/report/internal/json/wire/inspection-path-index.js';
import { collectProjectedPaths, reindexInspectionRecords } from './projection-paths.js';
import type { ProjectedPaths } from './projection-paths.js';
import type { InspectionRecords } from '@repometry/report/internal/json/wire/inspection-records.js';
import { shareSections } from './inspection-assets.js';
import { ExportReceipt, prepareProjection, projectionCache, ProjectionBlocks } from './projection-cache.js';
import type { LoadProjection } from './projection-cache.js';
import { writePages } from './inspection-pages.js';
import type { InspectionDraft, WriteViewerAsset } from './inspection-assets.js';
import type { ViewerSummary } from '@repometry/report/internal/json/wire/viewer-summary.js';
import { encodeViewerSummary, summaryBlockSize } from '@repometry/report/internal/json/wire/viewer-summary.js';
import { versionAssets } from './asset-versions.js';
import { appDirectory, readBrowserScript, resourceDirectory } from './viewer-assets.js';
import { exportManifest, exportManifestName, readExportDestination } from './export-destination.js';
import { prepareInWorkers, prepareRecordsInWorkers } from './local-export.js';
import { count, silentProgress } from '@repometry/core/internal/model/progress.js';
import type { Progress } from '@repometry/core/internal/model/progress.js';

const wireDirectory = new URL('.', import.meta.resolve('@repometry/report/internal/json/wire/summary-model.js'));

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
  readonly change?: ViewerChange;
  readonly title?: string;
  /** The repo's own name, which titles the report when no title is given. */
  readonly repository?: string;
  readonly sources?: SourceLocator;
  readonly branch?: string;
  readonly readCommitMetadata?: ReadCommitMetadata;
  readonly parallel?: boolean;
  readonly cache?: string;
  /** Where a long export says what it is doing. */
  readonly progress?: Progress;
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

function exportChanged(sha: string): Error {
  return new Error(`Inspection changed during export: ${sha}. Retry the export.`);
}

async function projectInspection(report: Report, options: SiteOptions, write: WriteViewerAsset,
  readAdvisory?: ReportReader['readAdvisory'], projection?: ReturnType<typeof metricProjection>) {
  const dependencies = await loadDependencyAsset(report, readAdvisory);
  for (const [name, bytes] of dependencies?.files ?? []) await write(name, bytes);
  return inspectionAsset(report, options, dependencies?.path, projection);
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

/** Holds compact projections until the shared path index is known, spilling larger exports to staging. */
async function prepareLocalSite(reader: ReportReader, session: ExportReportReader, options: SiteOptions, staging: string,
  write: WriteViewerAsset, registerPrepared: (paths: Iterable<string>) => void) {
  const paths = new InspectionPathCollector();
  const summaries: CommitSummary[] = [];
  const signatures = new Map<string, string>();
  const prepared = new Map<string, { readonly contents: string; readonly bytes?: Buffer; readonly paths?: ProjectedPaths; readonly load?: LoadProjection; readonly spooled?: boolean }>();
  const spool = join(staging, 'prepared');
  const subjects = (await reader.subjects!()).filter(subject => subject.kind === 'commit');
  const progress = options.progress ?? silentProgress;
  progress.phase(`Reading ${count(subjects.length)} inspections.`, 'reading the inspections');
  const cache = options.cache === undefined ? undefined : await projectionCache(options.cache, options);
  const parallel = options.parallel && subjects.length >= 100
    ? await prepareInWorkers(await session.ordered(subjects), session.directory, staging, spool, options, cache) : undefined;
  if (parallel) {
    for (const group of parallel) {
      paths.merge(group.paths);
      registerPrepared(group.dependencies);
      for (const { row, contents, signature } of group.prepared) {
        if (signature !== undefined) signatures.set(row.sha, contents + signature);
        summaries.push(row);
        prepared.set(row.sha, { contents });
      }
    }
  }
  const blocks = cache === undefined ? undefined : new ProjectionBlocks(cache);
  const readAdvisory = reader.readAdvisory?.bind(reader);
  const knownPaths = new Map<string, ProjectedPaths[number]>();
  const knownDirectories = new Map<string, ProjectedPaths[number]>();
  let inMemory = 0;
  let spilled = false;
  for (const [index, subject] of (parallel ? [] : subjects).entries()) {
    progress.step(index, subjects.length, 'inspections read');
    const current = await (cache === undefined ? session.read(subject).then(async ({ report, revision, contents }) => {
      const projection = metricProjection(report);
      const asset = await projectInspection(report, options, write, readAdvisory, projection);
      paths.add(asset.inspection);
      return { row: projectCommitSummary(report, revision, projection), contents, bytes: serialize(asset), paths: undefined, signature: undefined, load: undefined };
    }) : prepareProjection(session, subject, options, cache, blocks!, readAdvisory).then(async projection => {
      for (const [name, bytes] of projection.dependencies ?? []) await write(name, bytes);
      collectProjectedPaths(paths, projection.paths);
      const local = projection.paths.map(entry => {
        const [path, directory] = entry;
        const known = directory ? knownDirectories : knownPaths;
        const knownPath = known.get(path);
        if (knownPath !== undefined) return knownPath;
        known.set(path, entry);
        return entry;
      });
      return { ...projection, paths: local };
    })).catch(error => {
      if (!hasCode(error, 'ENOENT')) throw error;
      return undefined;
    });
    if (current === undefined) continue;
    const { row, contents, bytes, paths: local, signature, load } = current;
    if (signature !== undefined) signatures.set(row.sha, contents + signature);
    summaries.push(row);
    if (bytes === undefined) {
      prepared.set(subject.id, { contents, paths: local, load });
    } else if (inMemory + bytes.length <= (cache === undefined ? 48 : 16) * 1024 * 1024) {
      prepared.set(subject.id, { contents, bytes, paths: local, load });
      inMemory += bytes.length;
    } else {
      if (!spilled) {
        await mkdir(spool);
        spilled = true;
      }
      await writeFile(join(spool, subject.id), bytes);
      prepared.set(subject.id, { contents, paths: local, load, spooled: true });
    }
  }
  session.releaseDecodedObjects();
  progress.phase('Reading the commit history.', 'reading the history');
  const rows = orderSummaries(await withCommitMetadata(summaries, options.readCommitMetadata));
  const pathIndex = paths.text();
  const receipt = cache !== undefined && signatures.size === rows.length ? {
    cache, inputs: digest(JSON.stringify([rows, rows.map(row => signatures.get(row.sha)),
      options.sources, options.branch, options.change, options.title, options.repository])),
    async verify() {
      for (const [sha, { contents }] of prepared) {
        if (!await session.matches({ kind: 'commit', id: sha }, contents)) throw exportChanged(sha);
      }
    },
  } : undefined;
  progress.phase(`Writing details of ${count(rows.length)} commits.`, 'writing the commits');
  if (parallel) {
    async function* drafts(): AsyncIterable<InspectionDraft> {
      const sections = await prepareRecordsInWorkers(rows.map(row => row.sha), pathIndex, staging, spool, parallel!.length, progress, cache !== undefined);
      registerPrepared(sections.paths);
      for (let start = 0; start < rows.length; start += 24) {
        const bytes = await Promise.all(rows.slice(start, start + 24).map(async ({ sha }) => {
          const { contents } = prepared.get(sha)!;
          const [matches, frame] = await Promise.all([
            session.matches({ kind: 'commit', id: sha }, contents), readFile(join(sections.spool, sha)),
          ]);
          if (!matches) throw exportChanged(sha);
          return frame;
        }));
        for (const [offset, frame] of bytes.entries()) {
          const draft = deserialize(frame) as InspectionDraft;
          const expected = rows[start + offset]!.sha;
          if (draft.sha !== expected) throw new Error(`Inspection spool revision mismatch: ${expected}`);
          yield draft;
        }
      }
    }
    return { rows, pathIndex, drafts: drafts(), inspections: undefined, receipt };
  }
  async function* frames() {
    for (const { sha } of rows) {
      const { contents, bytes, paths, load, spooled } = prepared.get(sha)!;
      if (!await session.matches({ kind: 'commit', id: sha }, contents)) throw exportChanged(sha);
      prepared.delete(sha);
      yield { sha, paths, load, bytes: spooled ? await readFile(join(spool, sha)) : bytes };
    }
  }
  async function* inspections(): AsyncIterable<InspectionAsset> {
    for await (const { bytes } of frames()) yield deserialize(bytes!) as InspectionAsset;
  }
  async function* drafts(): AsyncIterable<InspectionDraft> {
    const index = new InspectionPaths(pathIndex);
    const shared = new Set<string>();
    for await (const { sha, paths, bytes, load } of frames()) {
      const local = await load!(paths!, bytes);
      const records = reindexInspectionRecords(local, paths!.map(([path, directory]) => index.id(path, directory)));
      yield { sha, records: await shareSections(records, shared, write) };
    }
  }
  return cache === undefined ? { rows, pathIndex, inspections: inspections(), drafts: undefined, receipt }
    : { rows, pathIndex, drafts: drafts(), inspections: undefined, receipt };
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
      : await prepareLocalSite(reader, session, options, staging, stage, names => {
        for (const name of names) {
          staged.add(name);
          requiredDirectories.add(name.slice(0, name.indexOf('/')));
        }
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
