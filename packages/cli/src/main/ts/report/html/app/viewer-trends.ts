// The Trends page: a grouped list of series, a period choice, and the chart for the chosen series.
import type { PublicHistoryEntry } from '../../json/wire/public-history-model.js';
import { renderBarChart, renderKindChart } from './viewer-chart.js';
import type { ChartPoint } from './viewer-chart.js';
import { count, element } from './viewer-dom.js';
import { splitter } from './viewer-layout.js';
import { definitionOf } from './viewer-metrics.js';
import type { Metric } from './viewer-metrics.js';
import { availableViews, charted, currentView, defaultPeriod, licenseKinds, licenseKindsAt, viewLabel, windowOf } from './viewer-trend-data.js';
import type { Period, TrendData, TrendView } from './viewer-trend-data.js';
import { periodControl, viewNavigation } from './viewer-trend-nav.js';
import { debtChanges, seriesPoints, signedDuration, tickUnit, trendLegend } from './viewer-trend-points.js';
import { profileLines, profileSwitch, renderSeries } from './viewer-trend-series.js';

export type { Period, TrendData, TrendView } from './viewer-trend-data.js';

const definitions: Partial<Record<TrendView, string>> = {
  'debt-changes': 'Change in estimated remediation time from the previous inspection.',
  'diff-coverage': 'Coverage of added lines in saved pull request reviews, against each review threshold.',
  'license-kinds': 'Checked dependencies by license kind: OSI-approved, other licenses, and licenses that could not be identified.',
};

/** The series the page opens on: the one asked for, else technical debt, else the first this history has. */
function chosenView(views: readonly TrendView[], requested: TrendView | undefined): TrendView {
  const view = requested && currentView(requested);
  if (view && views.includes(view)) return view;
  return views.includes('debt') ? 'debt' : views[0] ?? 'code-lines';
}

interface Page {
  readonly data: TrendData;
  readonly selected: PublicHistoryEntry;
  readonly shown: readonly PublicHistoryEntry[];
  readonly view: TrendView;
  readonly frame: HTMLElement;
  readonly link: (sha: string) => string;
}

/** Remediation time as one bar per inspection's change; returns the legend under the chart. */
function drawDebtChanges({ data, selected, shown, frame, link }: Page): HTMLElement {
  const bars = debtChanges(data, shown, selected.sha, link);
  const chart = element('div', 'chart');
  const key = element('p', 'trend-key');
  const note = element('p', 'detail legend');
  frame.append(chart, key);
  const changes = bars.some(bar => bar.boundary);
  function draw(): void {
    const lines = profileLines();
    renderBarChart(chart, bars, { format: signedDuration, compact: data.compact, upIsWorse: true,
      tickUnit: tickUnit(bars.map(bar => bar.value), 'effort'), boundaries: lines });
    const text = trendLegend(bars, lines);
    note.textContent = text;
    note.hidden = text === '';
    key.hidden = !changes;
    key.replaceChildren(...changes ? [profileSwitch(lines, () => {
      draw();
      key.querySelector<HTMLButtonElement>('.trend-key-profile')?.focus();
    })] : []);
  }
  draw();
  return note;
}

/** The license kinds at a commit as the key and the hover card name them, bottom to top. */
function kindCounts(counts: ReturnType<typeof licenseKindsAt>): string[] {
  return licenseKinds.map(({ kind, name }) => `${name}: ${count(counts?.[kind])}`);
}

/** Each inspection's total of checked dependencies, with every kind and the total on its hover card. */
function licensePoints({ data, selected, shown, link }: Page): ChartPoint[] {
  return seriesPoints(data, shown, 'osi-licenses', selected.sha, link).map((entry, index) => {
    const counts = licenseKindsAt(data, shown[index]!);
    const total = counts ? counts.osi + counts.other + counts.unknown : null;
    const value = total === null ? 'No measurement' : `Total: ${count(total)}`;
    return { ...entry, value: total, flag: undefined,
      title: `${entry.tip.commit}, ${entry.tip.heading}: ${counts ? `${kindCounts(counts).join(', ')}, total ${count(total)}` : value}`,
      tip: { ...entry.tip, value, change: null, notes: [...counts ? kindCounts(counts) : [], ...entry.tip.notes] } };
  });
}

/**
 * The checked dependencies by license kind, a step line each in the Legal ring's colours; the key names each kind with its count
 * at the selected commit, a kind absent from the whole window included.
 */
function drawLicenseKinds(page: Page): null {
  const { data, selected, shown, frame } = page;
  const chart = element('div', 'chart license-kinds');
  const key = element('p', 'trend-key license-kinds');
  frame.append(chart, key);
  const points = licensePoints(page);
  const counts = licenseKindsAt(data, selected);
  key.replaceChildren(...licenseKinds.map(({ kind, name, band }) => {
    const item = element('span', 'trend-key-kind');
    const swatch = element('span', 'license-swatch');
    swatch.dataset.band = band;
    item.append(swatch, name, element('span', 'trend-key-count', count(counts?.[kind])));
    return item;
  }));
  if (!points.some(point => point.value !== null)) {
    chart.append(element('p', 'detail empty', 'No measurements for this series in the shown inspections.'));
    return null;
  }
  const series = licenseKinds.map(({ kind, name, band }) => ({ name, band,
    values: shown.map(report => licenseKindsAt(data, report)?.[kind] ?? null) }));
  const summary = counts
    ? `Checked dependencies by license kind at ${selected.sha.slice(0, 7)}: ${kindCounts(counts).join(', ')}`
    : 'Checked dependencies by license kind';
  renderKindChart(chart, points, series, { format: count, compact: data.compact, summary });
  return null;
}

/**
 * The same chart as the Overview: the series, its companion in grey, and a key that switches either line. The title
 * repeats the item chosen in the sidebar; the key under the chart names each line. Returns the legend under the chart.
 */
function drawSeries({ data, selected, shown, view, frame, link }: Page): HTMLElement {
  const chart = element('div', 'chart');
  const key = element('p', 'trend-key');
  const note = element('p', 'detail legend');
  frame.append(chart, key);
  const metric = view as Metric;
  if (!renderSeries({ chart, key, note, data, shown, metric, selected: selected.sha, link }, { compact: data.compact })) {
    chart.append(element('p', 'detail empty', 'No measurements for this series in the shown inspections.'));
  }
  return note;
}

/** Renders the whole page; returns the slot for the changed-line coverage history when that view is chosen. */
export function renderTrendsPage(container: HTMLElement, data: TrendData, selected: PublicHistoryEntry,
  requested: TrendView | undefined, requestedPeriod: Period | undefined): HTMLElement | null {
  const views = availableViews(data);
  const view = chosenView(views, requested);
  const period = requestedPeriod ?? defaultPeriod(data.reports.length);
  const shown = charted(windowOf(data.reports, selected, period));
  const link = (sha: string) => data.link(sha, view, period);

  // The chart is the page; the series list is its sidebar, behind the same draggable separator as everywhere.
  const layout = element('div', 'trends-layout fx-split');
  const main = element('div', 'trend-main');
  layout.append(main, splitter(layout), viewNavigation(data, views, view, selected, period));
  const head = element('div', 'trend-head');
  const heading = element('div');
  heading.append(element('h2', 'trend-headline', viewLabel(view)));
  head.append(heading);
  // The title stands above the frame; the frame holds the period, the chart, its key, and what the series means.
  const frame = element('div', 'trend-frame panel');
  const tools = element('div', 'trend-frame-tools');
  tools.append(periodControl(data, selected.sha, view, period));
  frame.append(tools);
  main.append(head, frame);

  const page: Page = { data, selected, shown, view, frame, link };
  const slot = view === 'diff-coverage' ? element('div', 'trend-slot') : null;
  if (slot) frame.append(slot);
  const draw = view === 'debt-changes' ? drawDebtChanges : view === 'license-kinds' ? drawLicenseKinds : drawSeries;
  const legend = slot ? null : draw(page);
  frame.append(element('p', 'detail', definitions[view] ?? definitionOf(view as Metric)));
  if (legend) frame.append(legend);
  container.replaceChildren(layout);
  return slot;
}

