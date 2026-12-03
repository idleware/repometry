// The viewer's data: the repository summary, which lists every inspected commit, and each commit's inspection on demand.
import { inspectionDecoder } from '../../json/wire/inspection-delta.js';
import { decodeViewerSummary } from '../../json/wire/viewer-summary.js';
import { summarySchema } from '../../json/wire/summary-model.js';
import type { InspectionAsset } from '../../json/wire/inspection-details-model.js';
import type { InspectionContext } from '../../json/wire/inspection-context-model.js';
import type { PublicHistoryEntry, QualityHistory } from '../../json/wire/public-history-model.js';
import type { InspectionCounts, MetricDescriptor, RepositorySummary } from '../../json/wire/summary-model.js';
import { sourceLocator } from './viewer-source.js';
import type { SourceLocator } from './viewer-source.js';

export interface ViewerData {
  readonly reports: readonly PublicHistoryEntry[];
  readonly quality: QualityHistory['reports'];
  readonly context: Record<string, InspectionContext>;
  readonly counts: Record<string, InspectionCounts | undefined>;
  /** How many pull request reviews are saved; the summary counts them, so no page loads them to find out. */
  readonly pullReviewCount: number;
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
  const details = new Map(summary.commits.map(commit => [commit.sha, commit.detail]));
  const sources = sourceLocator(summary.sources);
  const decode = inspectionDecoder(async path => {
    const response = await fetch(`./${path}`);
    return response.ok ? response.text() : undefined;
  }, async path => {
    const response = await fetch(`./${path}`);
    return response.ok ? new Uint8Array(await response.arrayBuffer()) : undefined;
  });
  function readInspection(path: string, sha: string): Promise<InspectionAsset | null> {
    const prefix = `${mode === 'local' ? 'inspection' : 'details'}/${sha}-`;
    if (!path.startsWith(prefix) || !/^[a-f0-9]{64}\.json$/.test(path.slice(prefix.length))) return Promise.resolve(null);
    return decode(path).catch(() => null);
  }
  return {
    reports: summary.commits,
    quality: Object.fromEntries(summary.commits.map(commit => [commit.sha, commit.quality])),
    context: Object.fromEntries(summary.commits.map(commit => [commit.sha, {
      exclusions: null, boundary: commit.profileBoundary ?? null, security: commit.counts?.security,
    }])),
    counts: Object.fromEntries(summary.commits.map(commit => [commit.sha, commit.counts])),
    pullReviewCount: summary.pullReviewCount ?? 0,
    ...(Array.isArray(summary.metrics) ? { metrics: summary.metrics } : {}),
    ...(sources ? { sources } : {}),
    ...(typeof summary.source?.branch === 'string' && summary.source.branch.trim() ? { branch: summary.source.branch.trim() } : {}),
    async loadDetails(sha) {
      const path = details.get(sha);
      if (path === undefined) return null;
      const asset = await readInspection(path, sha);
      if (asset) return asset;
      const next = await readSummary('reload').catch(() => null);
      if (!next) return null;
      if (next.commits.find(commit => commit.sha === sha)?.detail !== path) throw new ViewerSummaryChanged();
      return readInspection(path, sha);
    },
  };
}

async function readSummary(cache?: RequestCache): Promise<RepositorySummary> {
  const response = await fetch('./summary.json', { cache });
  if (!response.ok) throw new Error('Could not load the repository summary');
  const data = decodeViewerSummary(await response.json()) as RepositorySummary | undefined;
  if (data?.schema !== summarySchema || !Array.isArray(data.commits)
    || data.commits.some(commit => !shaPattern.test(commit.sha) || !commit.quality)) throw new Error('Unsupported repository summary');
  return data;
}
