import type { InspectionContext } from '../../json/wire/inspection-context-model.js';
import type { InspectionDetails } from '../../json/wire/inspection-details-model.js';
import type { QualitySummary } from '../../json/wire/domain-types.js';
import type { PublicHistoryEntry } from '../../json/wire/public-history-model.js';
import { byId, element, link, parentPath } from './viewer-dom.js';
import { difference, formatMetric, labelOf, metricValue } from './viewer-metrics.js';
import type { BuiltinMetric, Direction, Metric } from './viewer-metrics.js';
import { legalLink, renderDigestHead, securityLink, smellsLink, uncoveredLink } from './viewer-overview-cards.js';
import { href } from './viewer-route.js';
import { commitTime } from './viewer-trend-data.js';

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/**
 * Each quality area brings its own figures under the chart, and a second series drawn in grey behind the first:
 * maintainability pairs the debt ratio with the remediation time, coverage pairs the ratio with the uncovered lines.
 */
const areas: Partial<Record<BuiltinMetric, readonly BuiltinMetric[]>> = {
  debt: ['debt', 'effort', 'duplication', 'complexity'],
  coverage: ['coverage', 'coverable-lines', 'covered-lines', 'uncovered-lines'],
  legal: ['legal', 'osi-licenses', 'other-licenses', 'unknown-licenses'],
  security: ['security', 'security-high', 'security-medium', 'security-low'],
  complexity: ['complexity', 'functions', 'cognitive', 'code-lines'],
  dependencies: ['dependencies', 'direct-dependencies', 'dependencies-with-findings'],
  // The Digest: the repository's size and history.
  'code-lines': ['code-lines', 'commits', 'contributors'],
};

const emptyAreas: Partial<Record<BuiltinMetric, string>> = {
  coverage: 'No coverage report for this commit.',
  security: 'No security scanner report for this commit.',
  legal: 'No license data for this commit. Add a lockfile with license data or import an SBOM.',
  dependencies: 'No dependency inventory for this commit. Add a lockfile or import an SBOM.',
};

/** Figures a lockfile may not record, such as which packages are direct: a missing value reads so, never as zero. */
const unrecorded: ReadonlySet<Metric> = new Set<Metric>(['direct-dependencies']);

/** The history's counts, which only a report built from a full Git history carries. */
const fromGit: ReadonlySet<Metric> = new Set<Metric>(['commits', 'contributors']);

/** The figures that count findings lead to them; uncovered lines lead to the files that hold them. */
const findingLinks: Partial<Record<Metric, (sha: string) => string>> = {
  effort: smellsLink,
  duplication: sha => href({ page: 'issues', sha, category: 'duplication' }),
  'uncovered-lines': uncoveredLink,
  security: sha => securityLink(sha),
  legal: legalLink,
  'security-high': sha => securityLink(sha, 'high'),
  'security-medium': sha => securityLink(sha, 'medium'),
  'security-low': sha => securityLink(sha, 'low'),
  'dependencies-with-findings': sha => href({ page: 'dependencies', sha, show: 'findings' }),
};

/** The most complex function's line, where the details name a function of that complexity. */
function functionLink(value: number, sha: string, details: InspectionDetails | undefined): string | undefined {
  const top = details?.functions.find(item => item.complexity === value);
  if (!top) return undefined;
  return href({ page: 'metrics', sha, file: top.path, directory: parentPath(top.path), ...top.line ? { line: top.line } : {} });
}

/**
 * Where a lead figure leads, when it counts things the report lists: remediation time to the code smells it prices,
 * duplication to the duplicated code, uncovered lines to the files that hold them, security counts to the findings,
 * and the most complex function to its line. Ratios and sizes lead nowhere.
 */
function figureLink(metric: Metric, value: number, sha: string, details: InspectionDetails | undefined): string | undefined {
  if (metric === 'complexity') return functionLink(value, sha, details);
  return findingLinks[metric]?.(sha);
}

/** What a change is measured from: the commit's time where it has one, else the inspection's. */
function sinceWhen(previous: PublicHistoryEntry | undefined): string {
  const time = previous ? commitTime(previous) : null;
  if (time !== null) return `the commit of ${dateTime.format(time)}`;
  const inspectedAt = Date.parse(previous?.generatedAt ?? '');
  return Number.isFinite(inspectedAt) ? `the inspection of ${dateTime.format(inspectedAt)}` : 'the previous inspection';
}

interface Figure {
  readonly metric: BuiltinMetric;
  readonly value: number | null;
  readonly change: { readonly text: string; readonly direction: Direction } | null;
}

interface History {
  readonly quality: Record<string, QualitySummary>;
  readonly context: Record<string, InspectionContext> | null;
}

/** A figure shows its change only when it moved, and only against an inspection under the same profile. */
function leadFigures(reports: readonly PublicHistoryEntry[], selected: PublicHistoryEntry, previous: PublicHistoryEntry | undefined,
  area: BuiltinMetric, history: History): Figure[] {
  const read = (report: PublicHistoryEntry, metric: BuiltinMetric) => metricValue(report, metric, history.quality[report.sha], history.context?.[report.sha]);
  const comparable = previous !== undefined && history.context?.[selected.sha]?.boundary !== 'changed';
  // A figure no inspection in the history measured is left out rather than shown as a dash: commits and contributors
  // are read from Git, recorded from this Repometry version on and not in a shallow clone.
  const recorded = (metric: BuiltinMetric) => !fromGit.has(metric) || reports.some(report => read(report, metric) !== null);
  return (areas[area] ?? areas.debt!).filter(recorded).map(metric => {
    const value = read(selected, metric);
    const prior = comparable ? read(previous, metric) : null;
    return { metric, value, change: value !== null && prior !== null ? difference(value, prior, metric) : null };
  });
}

/** A figure: a name and a value at the commit, with its change under it; a figure that is no metric has a note there. */
function figureNode(label: string, value: string | HTMLElement, delta: HTMLElement): HTMLElement {
  const node = element('div', 'figure');
  const shown = element('dd', 'figure-value');
  shown.append(value);
  node.append(element('dt', '', label), shown, delta);
  return node;
}

/**
 * The project license the Legal chapter identified, linked to its file: last among the Digest's figures, first among
 * Legal's. Left out where the inspection names none.
 */
function licenseFigure(label: string, details: InspectionDetails | undefined, sha: string): HTMLElement[] {
  const project = (details as { readonly project?: { readonly license?: string; readonly licenseFile?: string } } | undefined)?.project;
  if (!project?.license) return [];
  const file = project.licenseFile;
  const value = file ? link(href({ page: 'metrics', sha, file, directory: parentPath(file) }), project.license) : project.license;
  return [figureNode(label, value, element('dd', 'figure-delta'))];
}

function figureValue({ metric, value }: Figure, sha: string, details: InspectionDetails | undefined): string | HTMLElement {
  if (value === null) return unrecorded.has(metric) ? element('span', 'figure-unrecorded', 'Not recorded') : '—';
  const destination = value > 0 ? figureLink(metric, value, sha, details) : undefined;
  return destination ? link(destination, formatMetric(value, metric)) : formatMetric(value, metric);
}

function figureDelta(figure: Figure, since: string): HTMLElement {
  const text = figure.change && figure.change.direction !== 'same' ? figure.change.text : '';
  const delta = element('dd', 'figure-delta', text);
  delta.dataset.direction = figure.change?.direction ?? 'none';
  if (text) delta.title = since;
  return delta;
}

/** The figures under the Overview's chart for the selected area, each with its change since the inspection before. */
export function renderLead(reports: readonly PublicHistoryEntry[], selected: PublicHistoryEntry, history: History, area: BuiltinMetric,
  details?: InspectionDetails): void {
  const previous = reports[reports.indexOf(selected) + 1];
  // The inspection details carry the root manifest's description and keywords, read for the commit in view.
  renderDigestHead(area === 'code-lines', (details as { readonly project?: { readonly description?: string; readonly keywords?: readonly string[] } } | undefined)?.project);
  const figures = leadFigures(reports, selected, previous, area, history);
  // An area with nothing measured at this commit says so once, instead of a row of dashes.
  if (figures.every(entry => entry.value === null)) {
    byId('lead').replaceChildren(element('p', 'lead-empty', emptyAreas[area] ?? 'Not measured for this commit.'));
    return;
  }
  const since = previous ? `Since ${sinceWhen(previous)} (${previous.sha.slice(0, 7)})` : '';
  byId('lead').replaceChildren(...area === 'legal' ? licenseFigure('Project license', details, selected.sha) : [],
    ...figures.map(figure => figureNode(labelOf(figure.metric), figureValue(figure, selected.sha, details), figureDelta(figure, since))),
    ...area === 'code-lines' ? licenseFigure('License', details, selected.sha) : []);
}
