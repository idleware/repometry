// The Digest tab's figure beside the chart: the code as one ring split by language, in the code map's frame.
import type { InspectionDetails } from '../../json/wire/inspection-details-model.js';
import { element, percent } from './viewer-dom.js';
import { isLockfile, languageColor, languageOf, useLanguages } from './viewer-languages.js';
import { ringCanvas, wedge } from './viewer-license-ring.js';
import { fullCircle, innerRadius, outerRadius, sectorPath, startAngle } from './viewer-map-shape.js';

type FileEntry = InspectionDetails['metrics']['files'][number];

/**
 * The code lines of every analysed file by its language, largest first. Lockfiles and files no plugin read carry no
 * code lines of their own, so they stay out: the ring is the code, not the tree.
 */
export function codeByLanguage(files: readonly FileEntry[]): (readonly [string, number])[] {
  const totals = new Map<string, number>();
  for (const entry of files) {
    const lines = entry.quality?.codeLines ?? 0;
    if (entry.analysed === false || isLockfile(entry.path) || lines <= 0) continue;
    const name = languageOf(entry);
    totals.set(name, (totals.get(name) ?? 0) + lines);
  }
  return [...totals].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]));
}

/** A share as the legend says it: a language too small to round to a tenth still reads as present. */
function share(ratio: number): string {
  return ratio > 0 && ratio < .001 ? '<0.1%' : percent(ratio);
}

/** The ring and its legend; without code lines, the frame alone. */
export function languageRing(details: InspectionDetails): HTMLElement {
  const panel = element('section', 'fx-sunburst fx-sunburst-compact license-map');
  // The names and colours come with the inspection's own language list, which file pages load on their own.
  useLanguages(details.metrics);
  const shares = codeByLanguage(details.metrics.files);
  const total = shares.reduce((sum, [, lines]) => sum + lines, 0);
  const svg = ringCanvas();
  const legend = element('div', 'fx-map-summary deps-ring-legend');
  panel.append(element('div', 'fx-map-heading'), svg, legend);
  if (!total) {
    svg.append(wedge(sectorPath(innerRadius, outerRadius, startAngle, startAngle + fullCircle), 'none'));
    panel.setAttribute('aria-label', 'No code lines in this inspection.');
    return panel;
  }
  let start = startAngle;
  const line = element('div');
  for (const [name, lines] of shares) {
    const end = start + lines / total * fullCircle;
    const piece = wedge(sectorPath(innerRadius, outerRadius, start, end), '', `${name} · ${share(lines / total)}`);
    piece.querySelector('path')!.style.fill = languageColor(name);
    svg.append(piece);
    start = end;
    const item = element('span');
    const swatch = element('span', 'license-swatch');
    swatch.style.background = languageColor(name);
    item.append(swatch, name, element('span', 'deps-quiet', share(lines / total)));
    line.append(item);
  }
  legend.append(line);
  panel.setAttribute('aria-label', `Code lines by language: ${shares.map(([name, lines]) => `${name} ${share(lines / total)}`).join(', ')}.`);
  return panel;
}
