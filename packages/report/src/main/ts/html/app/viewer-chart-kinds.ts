// A few counts on one scale, one step line per kind, each in its own colour, on the line chart's axes and markers.
import { pointLink, segments, stepPath } from './viewer-chart-points.js';
import type { ChartPoint } from './viewer-chart-points.js';
import { yAxis } from './viewer-chart-scale.js';
import { svgNode } from './viewer-chart-svg.js';
import type { Layout } from './viewer-chart-svg.js';
import { placeX } from './viewer-chart-x.js';

export interface KindSeries {
  readonly name: string;
  /** The palette band the line is drawn in, as `data-band`. */
  readonly band: string;
  /** One value per point, in the same order; null where the inspection measured nothing, which leaves a gap. */
  readonly values: readonly (number | null)[];
}

export interface KindOptions {
  readonly format: (value: number) => string;
  readonly compact: boolean;
}

/** A kind's line as the line chart draws one: steps through its measurements, nothing before the first. */
export function kindPath(values: readonly (number | null)[], x: (index: number) => number, y: (value: number) => number): string {
  return segments(values).map(segment => stepPath(segment, index => values[index]!, x, y)).join('');
}

/**
 * Every kind as its own step line on one scale from zero, no fill and no stacking; an inspection without license data
 * is a gap. Dots follow the line chart's rule, so a kind measured once still shows; the selected inspection's are filled.
 * The points carry the links and the hover cards; there is no hover dot, since there is no single line for it to sit on.
 */
export function kindChart(svg: SVGSVGElement, layout: Layout, points: readonly ChartPoint[], series: readonly KindSeries[],
  { format, compact }: KindOptions): void {
  svg.classList.add('tc-kinds');
  const measured = series.flatMap(kind => kind.values.filter((value): value is number => value !== null));
  const y = yAxis(svg, layout, { values: measured, ratio: false, count: compact ? 3 : 4, format, tickUnit: 1, zero: true });
  placeX(svg, layout, points);
  const x = (index: number) => layout.xs[index]!;
  for (const kind of series) {
    const d = kindPath(kind.values, x, y);
    if (!d) continue;
    const line = svgNode('path', 'tc-line tc-kind-line');
    line.setAttribute('data-band', kind.band);
    line.setAttribute('d', d);
    svg.append(line);
  }
  layout.ys = points.map(() => null);
  // As on the line chart: a dot per inspection only while the inspections are few and apart; otherwise the selected
  // one, the last one, and a kind's lone measurement, which has no line to show it.
  const sparse = points.length <= 12 && layout.xs.every((at, index) => index === 0 || at - layout.xs[index - 1]! >= 24);
  const last = points.length - 1;
  for (const [index, point] of points.entries()) {
    const present = series.filter(kind => kind.values[index] != null
      && (sparse || point.current || index === last || kind.values.filter(value => value !== null).length < 2));
    if (!present.length) continue;
    const link = pointLink(point, index);
    for (const kind of present) link.append(kindDot(kind.band, point.current, x(index), y(kind.values[index]!)));
    svg.append(link);
  }
}

function kindDot(band: string, current: boolean | undefined, cx: number, cy: number): SVGElement {
  const dot = svgNode('circle', `tc-dot tc-kind-dot${current ? ' tc-dot-current' : ''}`);
  dot.setAttribute('data-band', band);
  dot.setAttribute('cx', cx.toFixed(1));
  dot.setAttribute('cy', cy.toFixed(1));
  dot.setAttribute('r', current ? '5' : '3.5');
  return dot;
}
