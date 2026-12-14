// A series with its companion, as the Overview and the Trends page draw it, with a key that switches either line.
import type { PublicHistoryEntry } from '../../json/wire/public-history-model.js';
import { renderLineChart } from './viewer-chart.js';
import type { ChartPoint } from './viewer-chart.js';
import { element, store, stored } from './viewer-dom.js';
import { formatMetric, isPercent, labelOf } from './viewer-metrics.js';
import type { Metric } from './viewer-metrics.js';
import { trendValue } from './viewer-trend-data.js';
import type { TrendData } from './viewer-trend-data.js';
import { seriesPoints, tickUnit, trendLegend } from './viewer-trend-points.js';

/**
 * The measure drawn beside a series as a grey line on its own scale: the time behind the ratio, the lines behind the
 * share, the commits behind the code.
 */
export const companions: Readonly<Partial<Record<Metric, Metric>>> = { debt: 'effort', coverage: 'uncovered-lines', 'code-lines': 'commits' };
/** The measure drawn beside a series in a middle tone on the scale they share, counted in the same unit. */
const sharedCompanions: Readonly<Partial<Record<Metric, Metric>>> = { 'code-lines': 'all-lines' };

type Kind = 'main' | 'shared' | 'second';

interface Line {
  readonly series: Metric;
  readonly kind: Kind;
  readonly values: readonly (number | null)[];
}

const hiddenKey = 'repometry.hidden-series';
let hiddenSeries: Set<string> | undefined;

/** The lines switched off in the key, remembered for this viewer. */
function hidden(): Set<string> {
  if (hiddenSeries) return hiddenSeries;
  try {
    hiddenSeries = new Set(JSON.parse(stored(() => localStorage, hiddenKey) ?? '[]') as string[]);
  } catch {
    hiddenSeries = new Set();
  }
  return hiddenSeries;
}

const profileKey = 'repometry.profile-lines';

/** Whether the dashed lines at profile changes are drawn: off until the viewer switches them on, on both tabs. */
export function profileLines(): boolean {
  return stored(() => localStorage, profileKey) === 'on';
}

function remember(): void {
  store(() => localStorage, hiddenKey, JSON.stringify([...hidden()]));
}

interface SeriesOptions {
  readonly compact: boolean;
  readonly height?: number | undefined;
  readonly labelCurrent?: boolean;
}

/** Where a series is drawn and what it draws: the chart and its key, the inspections shown, and the selected commit. */
interface SeriesView {
  readonly chart: HTMLElement;
  readonly key: HTMLElement;
  /** Where the footnote goes; it follows the key's profile switch. */
  readonly note?: HTMLElement | undefined;
  readonly data: TrendData;
  readonly shown: readonly PublicHistoryEntry[];
  readonly metric: Metric;
  readonly selected: string;
  readonly link: (sha: string) => string;
}

/** The card under the pointer names the grey series too. */
function withCompanion(points: readonly ChartPoint[], second: readonly (number | null)[], pair: Metric): ChartPoint[] {
  return points.map((entry, index) => {
    const value = second[index];
    if (value == null) return entry;
    return { ...entry, tip: { ...entry.tip, notes: [`${labelOf(pair)}: ${formatMetric(value, pair)}`, ...entry.tip.notes] } };
  });
}

/** One entry of the key: pressed while its line shows; the one line left stays, since a chart of nothing says nothing. */
function keyItem(series: Metric, kind: Kind, on: boolean, alone: boolean, toggle: () => void): HTMLButtonElement {
  const item = document.createElement('button');
  item.type = 'button';
  item.className = `trend-key-item trend-key-${kind}`;
  item.textContent = labelOf(series);
  item.setAttribute('aria-pressed', String(on));
  item.disabled = on && alone;
  item.addEventListener('click', toggle);
  return item;
}

/**
 * The key's entry for the dashed lines at profile changes: a dashed swatch, struck through while they are off. The key
 * is drawn anew on a click, and the new switch takes the focus.
 */
export function profileSwitch(on: boolean, redraw: () => void): HTMLButtonElement {
  const item = document.createElement('button');
  item.type = 'button';
  item.className = 'trend-key-item trend-key-profile';
  item.textContent = 'Profile changes';
  // The swatch is the key's own bar, painted as dashes.
  item.style.setProperty('--series', 'repeating-linear-gradient(90deg, var(--muted) 0 4px, transparent 4px 7px)');
  item.setAttribute('aria-pressed', String(on));
  item.addEventListener('click', () => {
    store(() => localStorage, profileKey, on ? 'off' : 'on');
    const key = item.parentElement;
    redraw();
    key?.querySelector<HTMLButtonElement>('.trend-key-profile')?.focus();
  });
  return item;
}

function emptySeries(chart: HTMLElement): void {
  chart.replaceChildren(element('p', 'detail empty', 'No measurements for this series in the shown inspections.'));
}

/**
 * A series with its companions, as the Overview draws it: the series in ink on the left scale, a companion of its unit
 * in a middle tone on that scale, a companion in grey on its own scale at the right, and a key whose entries switch
 * each line on and off. The last line shown cannot be switched off; the first line shown takes the left scale. The
 * choice is remembered for this viewer. Returns whether anything was drawn.
 */
export function renderSeries(view: SeriesView, options: SeriesOptions): boolean {
  const { chart, key, note, data, shown, metric, selected, link } = view;
  const lines: Line[] = [{ series: metric, kind: 'main', values: [] }];
  for (const [series, kind] of [[sharedCompanions[metric], 'shared'], [companions[metric], 'second']] as const) {
    const values = series ? shown.map(report => trendValue(data, report, series)) : [];
    // A companion earns its line only once it can draw one, that is, from two measurements on.
    if (values.filter(item => item !== null).length >= 2) lines.push({ series: series!, kind, values });
  }
  const main = seriesPoints(data, shown, metric, selected, link);
  const hasData = main.some(entry => entry.value !== null) || lines.length > 1;

  const changes = main.some(entry => entry.boundary);

  function draw(): void {
    const profile = profileLines();
    const on = lines.filter(line => !hidden().has(line.series));
    const visible = on.length ? on : lines.slice(0, 1);
    const [lead, ...beside] = visible as [Line, ...Line[]];
    const base = lead.kind === 'main' ? main : seriesPoints(data, shown, lead.series, selected, link);
    const points = beside.reduceRight((tipped, line) => withCompanion(tipped, line.values, line.series), base);
    const shared = beside.find(line => line.kind === 'shared');
    const own = beside.find(line => line.kind === 'second');
    chart.classList.toggle('chart-companion-only', lead.kind === 'second');
    chart.classList.toggle('chart-shared-only', lead.kind === 'shared');
    if (points.some(entry => entry.value !== null)) {
      renderLineChart(chart, points, { format: number => formatMetric(number, lead.series), ratio: isPercent(lead.series), compact: options.compact,
        height: options.height, tickUnit: tickUnit(points.map(entry => entry.value), lead.series), labelCurrent: options.labelCurrent ?? true,
        boundaries: profile, shared: shared?.values,
        secondary: own && { values: own.values, format: number => formatMetric(number, own.series), tickUnit: tickUnit(own.values, own.series) } });
    } else emptySeries(chart);
    if (note) {
      const text = trendLegend(main, profile);
      note.textContent = text;
      note.hidden = text === '';
    }
    key.hidden = lines.length < 2 && !changes;
    const items = lines.length < 2 ? [] : lines.map(line => keyItem(line.series, line.kind, visible.includes(line), visible.length < 2, () => {
      if (visible.includes(line)) hidden().add(line.series);
      else hidden().delete(line.series);
      remember();
      draw();
      key.querySelector<HTMLButtonElement>(`.trend-key-${line.kind}`)?.focus();
    }));
    if (changes) items.push(profileSwitch(profile, draw));
    key.replaceChildren(...items);
  }
  if (hasData) draw();
  else {
    chart.replaceChildren();
    key.hidden = true;
  }
  return hasData;
}

