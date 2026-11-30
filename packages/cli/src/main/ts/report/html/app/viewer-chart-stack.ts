// Stacked step areas: a few counts per inspection, each layer on the ones below, on the line chart's axes.
import { valueLabel } from './viewer-chart-label.js';
import { pointLink } from './viewer-chart-points.js';
import type { ChartPoint } from './viewer-chart-points.js';
import { yAxis } from './viewer-chart-scale.js';
import { line, svgNode } from './viewer-chart-svg.js';
import type { Layout } from './viewer-chart-svg.js';
import { placeX } from './viewer-chart-x.js';

export interface StackLayer {
  readonly name: string;
  /** The palette band the layer is painted in, as `data-band`. */
  readonly band: string;
  /** One value per point, in the same order; null where the inspection measured nothing. */
  readonly values: readonly (number | null)[];
}

export interface StackOptions {
  readonly format: (value: number) => string;
  readonly compact: boolean;
}

/** A layer's edges at the measured points: what lies below it, and its own top. */
export interface StackBand {
  readonly layer: number;
  readonly lower: readonly number[];
  readonly upper: readonly number[];
}

/**
 * Each layer's lower and upper edge at the measured points, bottom to top. A point is measured where any layer has a
 * value; a layer without one there counts zero. A layer that is zero at every point draws nothing and is left out.
 */
export function stackBands(layers: readonly StackLayer[]): { measured: number[]; bands: StackBand[] } {
  const length = Math.max(0, ...layers.map(layer => layer.values.length));
  const measured = Array.from({ length }, (_, index) => index).filter(index => layers.some(layer => layer.values[index] != null));
  let base = measured.map(() => 0);
  const bands: StackBand[] = [];
  for (const [index, layer] of layers.entries()) {
    const heights = measured.map(at => layer.values[at] ?? 0);
    if (heights.every(height => height === 0)) continue;
    const upper = heights.map((height, order) => base[order]! + height);
    bands.push({ layer: index, lower: base, upper });
    base = upper;
  }
  return { measured, bands };
}

/**
 * A layer as a closed step area: the top edge holds each value until the next measured commit, as the line chart's
 * steps do, and the bottom edge returns the same way. Runs of equal values are one stroke. A lone point is a narrow column.
 */
export function areaPath(xs: readonly number[], band: Pick<StackBand, 'lower' | 'upper'>, y: (value: number) => number): string {
  const lone = xs.length === 1;
  const at = lone ? [xs[0]! - 3, xs[0]! + 3] : xs;
  const lower = lone ? [band.lower[0]!, band.lower[0]!] : band.lower;
  const upper = lone ? [band.upper[0]!, band.upper[0]!] : band.upper;
  const last = at.length - 1;
  const px = (value: number) => value.toFixed(1);
  let path = `M${px(at[0]!)},${px(y(upper[0]!))}`;
  for (let index = 1; index <= last; index += 1) {
    if (upper[index] !== upper[index - 1]) path += `H${px(at[index]!)}V${px(y(upper[index]!))}`;
  }
  path += `H${px(at[last]!)}V${px(y(lower[last]!))}`;
  for (let index = last - 1; index >= 0; index -= 1) {
    if (lower[index] !== lower[index + 1]) path += `H${px(at[index + 1]!)}V${px(y(lower[index]!))}`;
  }
  return `${path}H${px(at[0]!)}Z`;
}

/**
 * The layers stacked from zero, each in its band, with the total on the value axis. The selected commit stands as a
 * vertical marker from the top of the stack to the base, labelled with its total; it links to the commit like a dot.
 */
export function stackChart(svg: SVGSVGElement, layout: Layout, points: readonly ChartPoint[], layers: readonly StackLayer[],
  { format, compact }: StackOptions): void {
  svg.classList.add('tc-stack');
  const { measured, bands } = stackBands(layers);
  const tops = measured.map(index => points[index]?.value ?? 0);
  const y = yAxis(svg, layout, { values: tops, ratio: false, count: compact ? 3 : 4, format, tickUnit: 1, zero: true });
  placeX(svg, layout, points);
  const xs = measured.map(index => layout.xs[index]!);
  for (const band of bands) {
    const area = svgNode('path', 'tc-area');
    area.setAttribute('data-band', layers[band.layer]!.band);
    area.setAttribute('d', areaPath(xs, band, y));
    svg.append(area);
  }
  layout.ys = points.map(point => point.value === null ? null : y(point.value));
  const selected = points.findIndex(point => point.current && point.value !== null);
  if (selected < 0) return;
  const point = points[selected]!;
  const x = layout.xs[selected]!;
  const axis = layout.top + layout.plotHeight;
  const link = pointLink(point, selected);
  link.append(line('tc-stack-current', { x1: x, x2: x, y1: Math.min(y(point.value!), axis - 4), y2: axis }),
    valueLabel({ points, x: index => layout.xs[index]!, y, format, axis }, selected));
  svg.append(link);
}
