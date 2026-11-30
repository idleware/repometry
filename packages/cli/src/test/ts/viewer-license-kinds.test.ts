import assert from 'node:assert/strict';
import { test } from 'node:test';
import { areaPath, stackBands } from '../../main/ts/report/html/app/viewer-chart-stack.js';
import { useCatalog } from '../../main/ts/report/html/app/viewer-metrics.js';
import { availableViews, currentView, groups, isTrendView, licenseKinds, licenseKindsAt, viewMetric } from '../../main/ts/report/html/app/viewer-trend-data.js';
import type { TrendData, TrendView } from '../../main/ts/report/html/app/viewer-trend-data.js';
import type { QualitySummary } from '../../main/ts/report/json/wire/domain-types.js';
import type { PublicHistoryEntry } from '../../main/ts/report/json/wire/public-history-model.js';

const report = (sha: string) => ({ sha: sha.repeat(40) } as unknown as PublicHistoryEntry);
const legal = (osi: number, other: number, unknown: number) => ({ legal: { licenseKinds: { osi, other, unknown } } } as unknown as QualitySummary);

// Oldest first, as the chart shows them: an inspection without license data, then a mixed history.
const shown = ['a', 'b', 'c', 'd'].map(report);
const quality: Record<string, QualitySummary> = {
  [shown[1]!.sha]: legal(80, 0, 2),
  [shown[2]!.sha]: legal(85, 3, 0),
  [shown[3]!.sha]: legal(89, 3, 1),
};
const data = (reports: PublicHistoryEntry[], summaries = quality): TrendData =>
  ({ reports, quality: summaries, context: null, compact: false, reviews: 0, link: () => '' });

const layers = licenseKinds.map(({ kind, name, band }) => ({ name, band,
  values: shown.map(entry => licenseKindsAt(data(shown), entry)?.[kind] ?? null) }));

test('the Legal group lists one license-kinds chart in place of a series per kind', () => {
  useCatalog([]);
  const legalGroup = groups().find(([group]) => group === 'Legal')![1];
  assert.ok(legalGroup.includes('license-kinds'));
  assert.ok(!legalGroup.some(view => /-licenses$/.test(view)));
  assert.equal(viewMetric('license-kinds'), null);
});

test('old links to a kind of license open the license-kinds chart', () => {
  useCatalog([]);
  for (const old of ['osi-licenses', 'other-licenses', 'unknown-licenses']) {
    assert.ok(isTrendView(old));
    assert.equal(currentView(old as TrendView), 'license-kinds');
  }
  assert.ok(isTrendView('license-kinds'));
  assert.equal(currentView('debt'), 'debt');
});

test('license kinds are a view only where some inspection read licenses', () => {
  useCatalog([]);
  assert.ok(availableViews(data(shown)).includes('license-kinds'));
  assert.ok(!availableViews(data(shown, {})).includes('license-kinds'));
});

test('each inspection keeps its own counts per kind, bottom to top, and one without license data has none', () => {
  assert.deepEqual(layers.map(layer => [layer.name, layer.band, layer.values]), [
    ['OSI-approved', '0', [null, 80, 85, 89]],
    ['Other', '2', [null, 0, 3, 3]],
    ['Unknown', 'none', [null, 2, 0, 1]],
  ]);
  const { measured, bands } = stackBands(layers);
  assert.deepEqual(measured, [1, 2, 3]);
  assert.deepEqual(bands.map(band => [band.layer, band.lower, band.upper]), [
    [0, [0, 0, 0], [80, 85, 89]],
    [1, [80, 85, 89], [80, 88, 92]],
    [2, [80, 88, 92], [82, 88, 93]],
  ]);
});

test('a kind that is zero over the whole window draws no area', () => {
  const osiOnly = [{ name: 'OSI-approved', band: '0', values: [89, 89] }, { name: 'Other', band: '2', values: [0, 0] },
    { name: 'Unknown', band: 'none', values: [0, 0] }];
  const { bands } = stackBands(osiOnly);
  assert.deepEqual(bands.map(band => band.layer), [0]);
});

test('an area steps like the line chart and returns along the layer below', () => {
  const y = (value: number) => 100 - value;
  assert.equal(areaPath([10, 20, 30], { lower: [0, 0, 0], upper: [5, 5, 8] }, y), 'M10.0,95.0H30.0V92.0H30.0V100.0H10.0Z');
  assert.equal(areaPath([10, 20, 30], { lower: [1, 2, 2], upper: [3, 4, 4] }, y), 'M10.0,97.0H20.0V96.0H30.0V98.0H20.0V99.0H10.0Z');
  assert.equal(areaPath([10], { lower: [0], upper: [4] }, y), 'M7.0,96.0H13.0V100.0H7.0Z');
});
