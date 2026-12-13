import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { deserialize, serialize } from 'node:v8';
import { digest } from '@repometry/core/internal/model/snapshot.js';
import { count, silentProgress } from '@repometry/core/internal/model/progress.js';
import type { Progress } from '@repometry/core/internal/model/progress.js';
import { InspectionPathCollector, InspectionPaths } from '../../json/wire/inspection-path-index.js';
import type { CommitSummary, SourceLocator } from '../../json/wire/summary-model.js';
import type { ViewerChange } from '../../json/wire/change-model.js';
import type { InspectionAsset } from '../../json/wire/inspection-details-model.js';
import { inspectionAsset } from '../../json/projections/inspection-details.js';
import type { InspectionOptions } from '../../json/projections/inspection-details.js';
import { orderSummaries, projectCommitSummary, withCommitMetadata } from '../../json/projections/commit-summary.js';
import type { ReadCommitMetadata } from '../../json/projections/commit-summary.js';
import { metricProjection } from '../../json/projections/metric-values.js';
import type { ExportReportReader, Report, ReportReader } from '../../json/validation/report.js';
import { hasCode } from '../../json/store/directory.js';
import { loadDependencyAsset } from './dependency-assets.js';
import { internProjectionPaths, reindexInspectionRecords, sameProjectionPaths } from './projection-paths.js';
import type { ProjectedPaths } from './projection-paths.js';
import { shareSections } from './inspection-assets.js';
import type { InspectionDraft, WriteViewerAsset } from './inspection-assets.js';
import { prepareProjection, projectionCache, ProjectionBlocks } from './projection-cache.js';
import type { LoadProjection } from './projection-cache.js';
import { prepareInWorkers, prepareRecordsInWorkers } from './local-export.js';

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

export function exportChanged(sha: string): Error {
  return new Error(`Inspection changed during export: ${sha}. Retry the export.`);
}

export async function projectInspection(report: Report, options: SiteOptions, write: WriteViewerAsset,
  readAdvisory?: ReportReader['readAdvisory'], projection?: ReturnType<typeof metricProjection>) {
  const dependencies = await loadDependencyAsset(report, readAdvisory);
  for (const [name, bytes] of dependencies?.files ?? []) await write(name, bytes);
  return inspectionAsset(report, options, dependencies?.path, projection);
}

interface ProjectionOutput {
  readonly staging: string;
  readonly write: WriteViewerAsset;
  readonly registerPrepared: (paths: Iterable<string>) => void;
}

/** Holds compact projections until the shared path index is known, spilling larger exports to staging. */
export async function prepareLocalSite(reader: ReportReader, session: ExportReportReader, options: SiteOptions,
  { staging, write, registerPrepared }: ProjectionOutput) {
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
    ? await prepareInWorkers(await session.ordered(subjects), { directory: session.directory, staging, spool, site: options, cache }) : undefined;
  if (parallel) recordParallel(parallel);
  const readAdvisory = reader.readAdvisory?.bind(reader);
  const context = cache === undefined ? undefined : {
    session, options, cache, blocks: new ProjectionBlocks(cache), readAdvisory,
  };
  if (!parallel) await collectSerial();
  session.releaseDecodedObjects();
  progress.phase('Reading the commit history.', 'reading the history');
  const rows = orderSummaries(await withCommitMetadata(summaries, options.readCommitMetadata));
  // A verified, unchanged export needs its summaries and receipt, but never writes an index.
  let indexText: string | undefined;
  const pathIndex = () => indexText ??= paths.text();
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
      const sections = await prepareRecordsInWorkers(rows.map(row => row.sha), {
        pathIndex: pathIndex(), staging, raw: spool, count: parallel!.length, progress, projected: cache !== undefined,
      });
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
  function recordParallel(groups: NonNullable<typeof parallel>): void {
    for (const group of groups) {
      paths.merge(group.paths);
      registerPrepared(group.dependencies);
      for (const { row, contents, signature } of group.prepared) {
        recordSummary(row, contents, signature);
        prepared.set(row.sha, { contents });
      }
    }
  }

  async function collectSerial(): Promise<void> {
    const knownPaths = new Map<string, ProjectedPaths[number]>();
    const knownDirectories = new Map<string, ProjectedPaths[number]>();
    let previousPaths: ProjectedPaths | undefined;
    const memoryLimit = (cache === undefined ? 48 : 16) * 1024 * 1024;
    let inMemory = 0;
    let spilled = false;
    for (const [index, subject] of subjects.entries()) {
      progress.step(index, subjects.length, 'inspections read');
      const current = await readProjection(subject);
      if (current === undefined) continue;
      const { row, contents, bytes, paths: local, signature, load } = current;
      recordSummary(row, contents, signature);
      if (bytes === undefined) {
        prepared.set(subject.id, { contents, paths: local, load });
        continue;
      }
      if (inMemory + bytes.length <= memoryLimit) {
        prepared.set(subject.id, { contents, bytes, paths: local, load });
        inMemory += bytes.length;
        continue;
      }
      if (!spilled) {
        await mkdir(spool);
        spilled = true;
      }
      await writeFile(join(spool, subject.id), bytes);
      prepared.set(subject.id, { contents, paths: local, load, spooled: true });
    }
    if (context !== undefined) paths.merge({ files: new Set(knownPaths.keys()), directories: new Set(knownDirectories.keys()) });

    function readProjection(subject: (typeof subjects)[number]) {
      return (context === undefined ? session.read(subject).then(async ({ report, revision, contents }) => {
        const projection = metricProjection(report);
        const asset = await projectInspection(report, options, write, readAdvisory, projection);
        paths.add(asset.inspection);
        return { row: projectCommitSummary(report, revision, projection), contents, bytes: serialize(asset), paths: undefined, signature: undefined, load: undefined };
      }) : prepareProjection(subject, context).then(async projection => {
        for (const [name, bytes] of projection.dependencies ?? []) await write(name, bytes);
        // Adjacent revisions can have the same ordered index even when their measurements change.
        if (previousPaths === undefined || !sameProjectionPaths(previousPaths, projection.paths)) {
          previousPaths = internProjectionPaths(projection.paths, knownPaths, knownDirectories);
        }
        return { ...projection, paths: previousPaths };
      })).catch(error => {
        if (!hasCode(error, 'ENOENT')) throw error;
        return undefined;
      });
    }
  }

  function recordSummary(row: CommitSummary, contents: string, signature: string | undefined): void {
    if (signature !== undefined) signatures.set(row.sha, contents + signature);
    summaries.push(row);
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
    const index = new InspectionPaths(pathIndex());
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
