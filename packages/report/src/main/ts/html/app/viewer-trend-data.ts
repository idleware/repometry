// What the Trends page can show: the series, grouped, that this history measured, and the slice of history in view.
import type { InspectionContext } from '../../json/wire/inspection-context-model.js';
import type { QualitySummary } from '../../json/wire/domain-types.js';
import type { PublicHistoryEntry } from '../../json/wire/public-history-model.js';
import { isMetric, labelOf, metricLabels, metricValue, pluginMetrics } from './viewer-metrics.js';
import type { Metric } from './viewer-metrics.js';

export type TrendView = Metric | 'debt-changes' | 'diff-coverage' | 'license-kinds';
export type Period = '30' | '100' | 'all';

export interface TrendData {
  readonly reports: readonly PublicHistoryEntry[];
  readonly total?: number;
  readonly quality: Record<string, QualitySummary>;
  readonly context: Record<string, InspectionContext> | null;
  readonly compact: boolean;
  /** How many pull request reviews are saved: changed-line coverage is a series only where there are some. */
  readonly reviews: number;
  /** Link to the Trends page for a commit, keeping or replacing the view and period. */
  readonly link: (sha: string, view?: TrendView, period?: Period) => string;
}

/** The views the viewer draws by hand rather than from one metric's values. */
const ownViews: ReadonlySet<TrendView> = new Set(['debt-changes', 'diff-coverage', 'license-kinds']);

const ownLabels: Partial<Record<TrendView, string>> = {
  debt: 'Technical debt', 'debt-changes': 'Technical debt changes', 'diff-coverage': 'Changed-line coverage',
  'license-kinds': 'License kinds',
};

export function viewLabel(view: TrendView): string {
  return ownLabels[view] ?? labelOf(view as Metric);
}

/** The metric a view reads at a commit; the views drawn by hand read none. */
export function viewMetric(view: TrendView): Metric | null {
  return ownViews.has(view) ? null : view as Metric;
}

const builtinGroups: readonly (readonly [string, readonly TrendView[]])[] = [
  ['Maintainability', ['debt', 'debt-changes', 'duplication', 'cognitive', 'complexity', 'smells']],
  // Branch and function coverage come from the registry, where the coverage report has them.
  ['Coverage', ['coverage', 'branch-coverage' as Metric, 'function-coverage' as Metric, 'diff-coverage']],
  ['Security', ['security']],
  // Checked dependencies come from the registry; one chart splits them by license kind.
  ['Legal', ['legal', 'license-kinds']],
  ['Size', ['code-lines', 'commits', 'contributors', 'files', 'functions', 'comments']],
];

/** A view the registry names, not one the viewer draws by hand. */
function pluginKey(view: TrendView): boolean {
  return !ownViews.has(view) && !(view in metricLabels);
}

/**
 * The series list: Repometry's own groups, with other plugins' metrics joining a group they name or one of their own.
 * A registry metric the groups already place keeps its place, and is left out where this history has no such metric.
 */
export function groups(): (readonly [string, readonly TrendView[]])[] {
  const placed = new Set<TrendView>(builtinGroups.flatMap(([, views]) => views));
  const trended = pluginMetrics().filter(spec => spec.trend);
  const keys = new Set(trended.map(spec => spec.key));
  const merged = new Map<string, TrendView[]>(builtinGroups.map(([group, views]) =>
    [group, views.filter(view => !pluginKey(view) || keys.has(view))]));
  for (const spec of trended.filter(spec => !placed.has(spec.key as TrendView))) {
    merged.set(spec.group, [...merged.get(spec.group) ?? [], spec.key as TrendView]);
  }
  return [...merged];
}

/** The series each license kind had before one chart drew them together; their old links open that chart. */
const mergedViews: ReadonlyMap<TrendView, TrendView> = new Map<TrendView, TrendView>([
  ['osi-licenses', 'license-kinds'], ['other-licenses', 'license-kinds'], ['unknown-licenses', 'license-kinds'],
]);

/** The view a link names, as the page lists it now. */
export function currentView(view: TrendView): TrendView {
  return mergedViews.get(view) ?? view;
}

export function isTrendView(value: string | null | undefined): value is TrendView {
  if (value === 'debt-changes' || value === 'diff-coverage' || value === 'license-kinds') return true;
  if (isMetric(value) && mergedViews.has(value)) return true;
  return isMetric(value) && groups().some(([, views]) => views.includes(value));
}

export function isPeriod(value: string | null | undefined): value is Period {
  return value === '30' || value === '100' || value === 'all';
}

/** A metric's value at a commit, read with the commit's own quality summary and context. */
export function trendValue(data: Pick<TrendData, 'quality' | 'context'>, report: PublicHistoryEntry, metric: Metric): number | null {
  return metricValue(report, metric, data.quality[report.sha], data.context?.[report.sha]);
}

/**
 * Views that have data in this history, in display order: debt changes need remediation times, and changed-line
 * coverage needs saved pull request reviews.
 */
export function availableViews(data: TrendData): TrendView[] {
  const has = (metric: Metric) => data.reports.some(report => trendValue(data, report, metric) !== null);
  const shown = (view: TrendView) => {
    if (view === 'diff-coverage') return data.reviews > 0;
    if (view === 'license-kinds') return data.reports.some(report => licenseKindsAt(data, report) !== null);
    return has(view === 'debt-changes' ? 'effort' : view);
  };
  return groups().flatMap(([, views]) => views).filter(shown);
}

export type LicenseKind = 'osi' | 'other' | 'unknown';

/**
 * The license kinds bottom to top, as the Overview's Legal ring and the Trends chart draw them. Each takes a step of the
 * map's grade palette: OSI-approved is the green of a clean grade, other licenses the amber of one worth a look, and
 * unknown the map's grey for no data.
 */
export const licenseKinds: readonly { readonly kind: LicenseKind; readonly name: string; readonly band: string }[] = [
  { kind: 'osi', name: 'OSI-approved', band: '0' },
  { kind: 'other', name: 'Other', band: '2' },
  { kind: 'unknown', name: 'Unknown', band: 'none' },
];

/** The checked dependencies of an inspection by license kind, or null where it read no licenses. */
export function licenseKindsAt(data: Pick<TrendData, 'quality'>, report: PublicHistoryEntry): Readonly<Record<LicenseKind, number>> | null {
  return data.quality[report.sha]?.legal?.licenseKinds ?? null;
}

/** The whole curve by default; only a very long history opens on its last hundred inspections. */
export function defaultPeriod(total: number): Period {
  return total <= 1000 ? 'all' : '100';
}

export interface Window { readonly start: number; readonly end: number }

const windows = new Map<string, Window & { readonly size: number; readonly total: number; readonly head: string | undefined }>();

/** The inspections shown for a period, oldest first, always including the selected one. */
export function windowOf(reports: readonly PublicHistoryEntry[], selected: PublicHistoryEntry, period: Period): PublicHistoryEntry[] {
  const limit = period === 'all' ? reports.length : Number(period);
  const { start, end } = stableWindow(reports, reports.indexOf(selected), limit, 'trends');
  return reports.slice(start, end).reverse();
}

/** Whether the slice shown last still fits: the same size over the same history, and the commit inside it. */
function keeps(previous: (Window & { size: number; total: number; head: string | undefined }) | undefined, index: number,
  shape: { size: number; total: number; head: string | undefined }): previous is Window & { size: number; total: number; head: string | undefined } {
  if (!previous || previous.size !== shape.size || previous.total !== shape.total) return false;
  return previous.head === shape.head && index >= previous.start && index < previous.end;
}

/**
 * The slice of history a chart shows, newest first by index. Picking a commit inside the current slice keeps it, so
 * the axes and scale stay where the eye left them; only a commit outside it moves the slice, which then centres on
 * that commit so its neighbours on both sides are in view. The newest commits are the default slice.
 */
export function stableWindow(reports: readonly PublicHistoryEntry[], index: number, size: number, key: string): Window {
  const shape = { size, total: reports.length, head: reports[0]?.sha };
  const previous = windows.get(key);
  let result: Window;
  if (keeps(previous, index, shape)) result = { start: previous.start, end: previous.end };
  else if (index < size) result = { start: 0, end: Math.min(size, shape.total) };
  else {
    const end = Math.min(shape.total, Math.max(0, index - Math.floor(size / 2)) + size);
    result = { start: Math.max(0, end - size), end };
  }
  windows.set(key, { ...result, ...shape });
  return result;
}

/** Commit time of an inspection, or null for exports made before commit times were recorded. */
export function commitTime(report: PublicHistoryEntry): number | null {
  const time = report.committedAt === undefined ? NaN : Date.parse(report.committedAt);
  return Number.isFinite(time) ? time : null;
}

/**
 * The inspections a time chart can place: when the history has commit times, one without (a root commit has no churn
 * window to read it from) cannot be put on the time axis, so it stays out of the chart and in the table.
 */
export function charted(shown: readonly PublicHistoryEntry[]): PublicHistoryEntry[] {
  const timed = shown.filter(report => commitTime(report) !== null);
  return timed.length ? timed : [...shown];
}
