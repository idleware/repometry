// The Legal tab's figure beside the chart: the checked dependencies as a ring split by license kind, with its legend.
import type { QualitySummary } from '../../json/wire/domain-types.js';
import { count, element, percent, svgElement } from './viewer-dom.js';

type LicenseKind = 'osi' | 'other' | 'unknown';

const kinds: readonly (readonly [LicenseKind, string])[] = [
  ['osi', 'OSI-approved'],
  ['other', 'Other licenses'],
  ['unknown', 'Unknown licenses'],
];

const radius = 46;
const circumference = 2 * Math.PI * radius;
/** A hairline of the page between segments, so two neighbours never read as one. */
const gap = 1.25;

function circle(className: string): SVGCircleElement {
  const node = svgElement('circle');
  node.setAttribute('class', className);
  node.setAttribute('cx', '60');
  node.setAttribute('cy', '60');
  node.setAttribute('r', String(radius));
  return node;
}

/** Unknown licenses are hatched: a share of what nobody could name, not a colour of its own. */
function hatch(): SVGDefsElement {
  const defs = svgElement('defs');
  const pattern = svgElement('pattern');
  pattern.id = 'license-hatch';
  pattern.setAttribute('width', '4');
  pattern.setAttribute('height', '4');
  pattern.setAttribute('patternUnits', 'userSpaceOnUse');
  pattern.setAttribute('patternTransform', 'rotate(45)');
  const line = svgElement('rect');
  line.setAttribute('width', '1.6');
  line.setAttribute('height', '4');
  pattern.append(line);
  defs.append(pattern);
  return defs;
}

function ring(counts: Readonly<Record<LicenseKind, number>> | undefined, total: number | undefined): SVGSVGElement {
  const svg = svgElement('svg');
  svg.setAttribute('class', 'license-ring-chart');
  svg.setAttribute('viewBox', '0 0 120 120');
  svg.setAttribute('aria-hidden', 'true');
  svg.append(hatch(), circle('license-track'));
  const sum = counts ? counts.osi + counts.other + counts.unknown : 0;
  const shown = kinds.filter(([kind]) => (counts?.[kind] ?? 0) > 0);
  let offset = 0;
  for (const [kind] of shown) {
    const length = counts![kind] / sum * circumference;
    const arc = circle(`license-arc license-${kind}`);
    const visible = shown.length > 1 ? Math.max(length - gap, .5) : length;
    arc.setAttribute('stroke-dasharray', `${visible} ${circumference}`);
    arc.setAttribute('stroke-dashoffset', String(-offset));
    svg.append(arc);
    offset += length;
  }
  const value = svgElement('text');
  value.setAttribute('class', 'license-ring-value');
  value.setAttribute('x', '60');
  value.setAttribute('y', '60');
  value.textContent = total === undefined ? '–' : count(total);
  const label = svgElement('text');
  label.setAttribute('class', 'license-ring-label');
  label.setAttribute('x', '60');
  label.setAttribute('y', '75');
  label.textContent = total === 1 ? 'dependency' : 'dependencies';
  svg.append(value, label);
  return svg;
}

/**
 * The checked dependencies by license kind: OSI-approved in the series ink, other licenses in its light grey, unknown
 * ones hatched. The legend gives each kind's count and share. Without license data the ring stays an empty track.
 */
export function licenseRing(legal: QualitySummary['legal']): HTMLElement {
  const figure = element('figure', 'license-ring');
  const counts = legal?.licenseKinds;
  figure.append(ring(counts, legal?.checked));
  if (!counts) return figure;
  const sum = counts.osi + counts.other + counts.unknown;
  const legend = element('dl', 'license-legend');
  for (const [kind, name] of kinds) {
    const row = element('div');
    row.dataset.kind = kind;
    const term = element('dt');
    term.append(element('span', `license-swatch license-${kind}`), name);
    const amount = element('dd', '', count(counts[kind]));
    const share = element('dd', 'license-share', sum > 0 ? percent(counts[kind] / sum) : '');
    row.append(term, amount, share);
    legend.append(row);
  }
  figure.append(legend);
  return figure;
}
