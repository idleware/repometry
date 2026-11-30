import assert from 'node:assert/strict';
import { test } from 'node:test';
import { kindPath } from '../../main/ts/report/html/app/viewer-chart-kinds.js';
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
});

test('a kind is a step line through its own measurements: nothing before the first, one point draws no line', () => {
  const x = (index: number) => index * 10;
  const y = (value: number) => 100 - value;
  assert.equal(kindPath([null, 80, 85, 85, 89], x, y), 'M10.0,20.0H20.0V15.0H40.0V11.0');
  assert.equal(kindPath([null, null, 3], x, y), '');
  assert.equal(kindPath([null, null], x, y), '');
});
