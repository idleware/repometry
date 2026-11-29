// The Legal tab's figure beside the chart: the checked dependencies as a ring split by license kind, in the code map's frame.
import type { QualitySummary } from '../../json/wire/domain-types.js';
import { count, element, percent, svgElement } from './viewer-dom.js';
import { fullCircle, innerRadius, outerRadius, sectorPath, startAngle } from './viewer-map-shape.js';

type LicenseKind = 'osi' | 'other' | 'unknown';

/**
 * Each kind takes a step of the map's grade palette: OSI-approved is the green of a clean grade, other licenses the
 * amber of one worth a look, and unknown the map's grey for no data.
 */
const kinds: readonly (readonly [LicenseKind, string, string])[] = [
  ['osi', 'OSI-approved', '0'],
  ['other', 'Other', '2'],
  ['unknown', 'Unknown', 'none'],
];

/** A ring's wedge in a band of the panel's palette, named on hover. */
export function wedge(outline: string, band: string, title?: string): SVGGElement {
  const group = svgElement('g');
  group.setAttribute('class', 'fx-wedge license-wedge');
  const path = svgElement('path');
  path.setAttribute('d', outline);
  path.setAttribute('data-band', band);
  group.append(path);
  if (title) {
    const tip = svgElement('title');
    tip.textContent = title;
    group.append(tip);
  }
  return group;
}

/** The code map's canvas, for a ring drawn in its place. */
export function ringCanvas(): SVGSVGElement {
  const svg = svgElement('svg');
  svg.setAttribute('class', 'fx-sunburst-chart');
  svg.setAttribute('viewBox', '0 0 400 400');
  svg.setAttribute('aria-hidden', 'true');
  return svg;
}

/** One ring the size of the code map's, a wedge per license kind; without license data, the map's grey ring. */
function ring(counts: Readonly<Record<LicenseKind, number>> | undefined): SVGSVGElement {
  const svg = ringCanvas();
  const sum = counts ? counts.osi + counts.other + counts.unknown : 0;
  if (!counts || sum === 0) {
    svg.append(wedge(sectorPath(innerRadius, outerRadius, startAngle, startAngle + fullCircle), 'none'));
    return svg;
  }
  let start = startAngle;
  for (const [kind, name, band] of kinds) {
    if (counts[kind] === 0) continue;
    const end = start + counts[kind] / sum * fullCircle;
    svg.append(wedge(sectorPath(innerRadius, outerRadius, start, end), band, `${name} · ${count(counts[kind])} · ${percent(counts[kind] / sum)}`));
    start = end;
  }
  return svg;
}

/**
 * The checked dependencies by license kind, framed like the compact code map so the column keeps its shape from tab
 * to tab: the switch's row, the ring, and the legend where the map's readout stands.
 */
export function licenseRing(legal: QualitySummary['legal']): HTMLElement {
  const panel = element('section', 'fx-sunburst fx-sunburst-compact license-map');
  panel.dataset.palette = 'grade';
  const counts = legal?.licenseKinds;
  const sum = counts ? counts.osi + counts.other + counts.unknown : 0;
  panel.setAttribute('aria-label', counts
    ? `Dependencies by license: ${kinds.map(([kind, name]) => `${name} ${count(counts[kind])}`).join(', ')}.`
    : 'No license data for this commit.');
  const legend = element('dl', 'fx-map-summary license-legend');
  if (counts) {
    for (const [kind, name, band] of kinds) {
      const row = element('div');
      row.dataset.kind = kind;
      if (sum > 0) row.title = percent(counts[kind] / sum);
      const term = element('dt');
      const swatch = element('span', 'license-swatch');
      swatch.dataset.band = band;
      term.append(swatch, name);
      row.append(term, element('dd', '', count(counts[kind])));
      legend.append(row);
    }
  }
  panel.append(element('div', 'fx-map-heading'), ring(counts), legend);
  return panel;
}
