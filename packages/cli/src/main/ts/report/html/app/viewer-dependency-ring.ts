// The Dependencies tab's figure beside the chart: the packages as one ring split by lockfile, in the code map's frame.
import type { InspectionDetails } from '../../json/wire/inspection-details-model.js';
import { count, element, quantity } from './viewer-dom.js';
import { unlabelled } from './viewer-dependency-rows.js';
import { ringCanvas, wedge } from './viewer-license-ring.js';
import { fullCircle, innerRadius, outerRadius, sectorPath, startAngle } from './viewer-map-shape.js';

type LicenseInputSummary = NonNullable<InspectionDetails['licenseInputs']>[number];

/** The lockfiles take the neutral palette from its darkest step: a count is neither good nor bad. */
const bands = ['3', '2', '1', '4', '0'] as const;

/** One lockfile's line of the legend: its swatch, path and packages, then its own labels with their counts. */
function legendLine(input: LicenseInputSummary, band: string): HTMLElement {
  const line = element('div');
  const name = element('span');
  const swatch = element('span', 'license-swatch');
  swatch.dataset.band = band;
  name.append(swatch, element('code', '', input.path), element('span', '', count(input.checked)));
  line.append(name);
  // Labels overlap, as a package can be dev and optional at once, so they are counted here and never drawn as shares.
  if (input.unlabelled) {
    const label = element('span', 'deps-ring-group');
    label.append(element('span', 'deps-quiet', unlabelled), element('span', 'deps-quiet', count(input.unlabelled)));
    line.append(label);
  }
  for (const group of input.groups.filter(item => item.count > 0)) {
    const label = element('span', 'deps-ring-group');
    label.append(element('code', '', group.name), element('span', 'deps-quiet', count(group.count)));
    line.append(label);
  }
  return line;
}

/**
 * The inspection's lockfiles and SBOMs, each a wedge as large as its share of the packages, framed like the compact
 * code map so the column keeps its shape from tab to tab. Without an inventory, the map's grey ring.
 */
export function dependencyRing(inputs: readonly LicenseInputSummary[] | undefined): HTMLElement {
  const panel = element('section', 'fx-sunburst fx-sunburst-compact license-map');
  panel.dataset.palette = 'neutral';
  const svg = ringCanvas();
  const legend = element('div', 'fx-map-summary deps-ring-legend');
  const total = inputs?.reduce((sum, input) => sum + input.checked, 0) ?? 0;
  panel.setAttribute('aria-label', inputs?.length
    ? `Dependencies by lockfile: ${inputs.map(input => `${input.path} ${count(input.checked)}`).join(', ')}.`
    : 'No dependency inventory for this commit.');
  if (!inputs?.length || total === 0) svg.append(wedge(sectorPath(innerRadius, outerRadius, startAngle, startAngle + fullCircle), 'none'));
  let start = startAngle;
  (inputs ?? []).forEach((input, index) => {
    const band = bands[index % bands.length]!;
    if (input.checked > 0) {
      const end = start + input.checked / total * fullCircle;
      svg.append(wedge(sectorPath(innerRadius, outerRadius, start, end), band, `${input.path} · ${quantity(input.checked, 'package')}`));
      start = end;
    }
    legend.append(legendLine(input, band));
  });
  panel.append(element('div', 'fx-map-heading'), svg, legend);
  return panel;
}
