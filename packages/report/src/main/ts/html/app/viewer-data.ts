// The viewer's data: the repository summary, which lists every inspected commit, and each commit's inspection on demand.
import { inspectionDecoder } from '../../json/wire/inspection-delta.js';
import { decodeViewerSummary, readSummaryBlocks, summaryBlockSize, validSummaryBlocks } from '../../json/wire/viewer-summary.js';
import type { ViewerSummary } from '../../json/wire/viewer-summary.js';
import { summarySchema } from '../../json/wire/summary-model.js';
import type { InspectionAsset } from '../../json/wire/inspection-details-model.js';
import type { InspectionContext } from '../../json/wire/inspection-context-model.js';
import type { PublicHistoryEntry, QualityHistory } from '../../json/wire/public-history-model.js';
import type { InspectionCounts, MetricDescriptor } from '../../json/wire/summary-model.js';
import { sourceLocator } from './viewer-source.js';
import type { SourceLocator } from './viewer-source.js';

export interface ViewerData {
  readonly reports: readonly PublicHistoryEntry[];
  readonly total: number;
  loadOlder?(): Promise<readonly PublicHistoryEntry[]>;
  readonly quality: QualityHistory['reports'];
  readonly context: Record<string, InspectionContext>;
  readonly counts: Record<string, InspectionCounts | undefined>;
  /** The branch whose first-parent history the commits are, when the configuration names it. */
  readonly branch?: string;
  /** The metrics the history's plugins declare; each commit's values are indexed by it. */
  readonly metrics?: readonly MetricDescriptor[];
  /** Where file sources come from, when the export names a place. */
  readonly sources?: SourceLocator;
  loadDetails(sha: string): Promise<InspectionAsset | null>;
}

const shaPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

export class ViewerSummaryChanged extends Error {
  constructor() {
    super('The repository summary changed');
    this.name = 'ViewerSummaryChanged';
  }
}

export async function loadViewerData(mode: string | undefined): Promise<ViewerData> {
  const summary = await readSummary();
  const reports = [...summary.commits];
  const metrics = [...(summary.metrics ?? [])];
  const quality: ViewerData['quality'] = Object.create(null);
  const context: ViewerData['context'] = Object.create(null);
  const counts: ViewerData['counts'] = Object.create(null);
  const details = new Map<string, string | undefined>();
  function record(commit: ViewerSummary['commits'][number]): void {
    details.set(commit.sha, commit.detail);
    quality[commit.sha] = commit.quality;
    counts[commit.sha] = commit.counts;
    context[commit.sha] = { exclusions: null, boundary: commit.profileBoundary ?? null, security: commit.counts?.security };
  }
  reports.forEach(record);
  const sources = sourceLocator(summary.sources);
  function decoder(cache?: RequestCache) {
    return inspectionDecoder(async path => {
      const response = await fetch(`./${path}`, { cache });
      return response.ok ? response.text() : undefined;
    }, async path => {
      const response = await fetch(`./${path}`, { cache });
      return response.ok ? new Uint8Array(await response.arrayBuffer()) : undefined;
    });
  }
  const decode = decoder();
  function readInspection(path: string, sha: string, read = decode): Promise<InspectionAsset | null> {
    const prefix = `${mode === 'local' ? 'inspection' : 'details'}/${sha}-`;
    if (!path.startsWith(prefix) || !/^[a-f0-9]{64}\.json$/.test(path.slice(prefix.length))) return Promise.resolve(null);
    return read(path).catch(() => null);
  }
  return {
    reports, quality, context, counts, metrics,
    total: reports.length + (summary.blocks?.length ?? 0) * summaryBlockSize,
    ...(summary.blocks ? { async loadOlder() {
      const prior = reports.length;
      const positions = new Map(metrics.map(({ id }, index) => [id, index]));
      for (const block of await readSummaryBlocks(summary, path => readSummaryJson(`./${path}`))) {
        const slots = block.metrics?.map(metric => {
          let position = positions.get(metric.id);
          if (position === undefined) {
            position = metrics.length;
            metrics.push(metric);
            positions.set(metric.id, position);
          }
          return position;
        });
        const remap = slots?.some((position, index) => position !== index) ? slots : undefined;
        for (const commit of block.commits) {
          const row = remap ? remapped(commit, remap) : commit;
          record(row);
          reports.push(row);
        }
      }
      return reports.slice(prior);
    } } : {}),
    ...(sources ? { sources } : {}),
    ...(typeof summary.source?.branch === 'string' && summary.source.branch.trim() ? { branch: summary.source.branch.trim() } : {}),
    async loadDetails(sha) {
      const path = details.get(sha);
      if (path === undefined) return null;
      const asset = await readInspection(path, sha);
      if (asset) return asset;
      const next = await readSummary('reload').catch(() => null);
      if (!next) return null;
      let current = next.commits.find(commit => commit.sha === sha);
      if (!current && next.blocks) {
        const older = await readSummaryBlocks(next, name => readSummaryJson(`./${name}`)).catch(() => null);
        if (!older) return null;
        current = older.flatMap(block => block.commits).find(commit => commit.sha === sha);
      }
      if (current?.detail !== path) throw new ViewerSummaryChanged();
      return readInspection(path, sha, decoder('reload'));
    },
  };
}

/** A commit's values at the positions the history's metric list gives them, where its block lists the metrics otherwise. */
function remapped(commit: ViewerSummary['commits'][number], remap: readonly number[]): ViewerSummary['commits'][number] {
  if (!commit.values) return commit;
  const values: Record<number, number | null> = {};
  for (const [index, value] of Object.entries(commit.values)) {
    const position = remap[Number(index)];
    if (position !== undefined) values[position] = value;
  }
  return { ...commit, values };
}

async function readSummaryJson(path: string, cache?: RequestCache): Promise<unknown> {
  const response = await fetch(path, { cache });
  if (!response.ok) throw new Error('Could not load the repository summary');
  return response.json();
}

async function readSummary(cache?: RequestCache): Promise<ViewerSummary> {
  const data = decodeViewerSummary(await readSummaryJson('./summary.json', cache)) as ViewerSummary | undefined;
  if (data?.schema !== summarySchema || !Array.isArray(data.commits)
    || !validSummaryBlocks(data.blocks, data.commits.length)
    || data.commits.some(commit => !commit || !shaPattern.test(commit.sha) || !commit.quality)) throw new Error('Unsupported repository summary');
  return data;
}
