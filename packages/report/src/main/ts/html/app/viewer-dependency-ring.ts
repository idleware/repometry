// The Dependencies tab's figure beside the chart: the packages as one ring split by their label sets, in the code map's frame.
import type { InspectionDetails } from '../../json/wire/inspection-details-model.js';
import { loadDependencies, loadedDependencies } from './viewer-dependency-data.js';
import type { DependencyInventory } from './viewer-dependency-data.js';
import { count, element, quantity, tallied } from './viewer-dom.js';
import { unlabelled } from './viewer-dependency-rows.js';
import { centredText } from './viewer-chart-svg.js';
import { ringCanvas, ringWedges } from './viewer-license-ring.js';
import { chartCenter } from './viewer-map-shape.js';

type LicenseInputSummary = NonNullable<InspectionDetails['licenseInputs']>[number];

/** A set is a category, neither good nor bad: the first five take a hue each in order, the rest share a grey. */
const hues = 5;

export interface LabelSet {
  /** The labels as the package manager wrote them, joined with " + "; "no label" for none. */
  readonly name: string;
  readonly count: number;
}

/**
 * Every package once, by the set of labels its lockfile gave it, so the sets add up to the packages. Labels are never
 * renamed or mapped across package managers; sets from different lockfiles merge only when their text is identical.
 * Largest first, "no label" last.
 */
export function labelSets(inventory: DependencyInventory): LabelSet[] {
  const totals = tallied(inventory.inputs.flatMap(input =>
    input.packages.map(item => item.groups.length ? item.groups.join(' + ') : unlabelled)));
  return [...totals].map(([name, amount]) => ({ name, count: amount }))
    .sort((left, right) => Number(left.name === unlabelled) - Number(right.name === unlabelled) || right.count - left.count
      || left.name.localeCompare(right.name));
}

/** The sectors, the total in the hole and the legend, once the inventory is at hand; until then, and without one, the frame alone. */
function draw(svg: SVGSVGElement, legend: HTMLElement, panel: HTMLElement, inventory: DependencyInventory | null | undefined): void {
  const sets = inventory ? labelSets(inventory) : [];
  const total = sets.reduce((sum, set) => sum + set.count, 0);
  const setBands = sets.map((set, index) => set.name === unlabelled ? 'none' : index < hues ? String(index) : 'rest');
  svg.replaceChildren(...ringWedges(sets.map((set, index) =>
    ({ amount: set.count, band: setBands[index]!, title: `${set.name} · ${quantity(set.count, 'package')}` }))));
  legend.replaceChildren();
  if (!total) return;
  const line = element('div');
  sets.forEach((set, index) => {
    const item = element('span');
    const swatch = element('span', 'license-swatch');
    swatch.dataset.band = setBands[index];
    item.append(swatch, element(set.name === unlabelled ? 'span' : 'code', set.name === unlabelled ? 'deps-quiet' : '', set.name),
      element('span', 'deps-quiet', count(set.count)));
    line.append(item);
  });
  const centre = centredText(count(total), 'deps-ring-total', chartCenter, chartCenter);
  centre.setAttribute('dominant-baseline', 'central');
  svg.append(centre);
  legend.append(line);
  panel.setAttribute('aria-label', `${quantity(total, 'package')} by label: ${sets.map(set => `${set.name} ${count(set.count)}`).join(', ')}.`);
}

/**
 * The inspection's packages by label set, each a wedge as large as its share, framed like the compact code map so the
 * column keeps its shape from tab to tab. The sets come from the inspection's dependency file, loaded once and shared.
 */
export function dependencyRing(inputs: readonly LicenseInputSummary[] | undefined, asset: string | undefined): HTMLElement {
  const panel = element('section', 'fx-sunburst fx-sunburst-compact license-map');
  panel.dataset.palette = 'category';
  panel.setAttribute('aria-label', inputs?.length ? 'Dependencies by label.' : 'No dependency inventory for this commit.');
  const svg = ringCanvas();
  const legend = element('div', 'fx-map-summary deps-ring-legend');
  panel.append(element('div', 'fx-map-heading'), svg, legend);
  const known = asset === undefined ? undefined : loadedDependencies(asset);
  draw(svg, legend, panel, known);
  if (asset !== undefined && known === undefined && inputs?.length) {
    // The ring may have been replaced by another commit or tab before the file arrives; then it is left alone.
    void loadDependencies(asset).then(inventory => { if (panel.isConnected) draw(svg, legend, panel, inventory); });
  }
  return panel;
}
