import { resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderBarChart, renderKindChart, renderLineChart } from '@repometry/report/internal/html/app/viewer-chart.js';
import type { ChartPoint } from '@repometry/report/internal/html/app/viewer-chart.js';
import { niceStep, niceTicks } from '@repometry/report/internal/html/app/viewer-chart-scale.js';

const day = 86_400_000;
const start = Date.UTC(2026, 0, 5, 12);

/** A chart point; `index` sets its commit, link and accessible name. */
function point(index: number, value: number | null, extra: Partial<ChartPoint> = {}): ChartPoint {
  return {
    value, label: `P${index}`, title: `Commit ${index}: ${value ?? 'No measurement'}`, href: `#/trends/c${index}`,
    current: false, partial: false, time: start + index * day,
    tip: { heading: `Day ${index}`, commit: `c${index}`, value: value === null ? 'No measurement' : String(value), notes: [] },
    ...extra,
  };
}

const series = (values: readonly (number | null)[], extra: (index: number) => Partial<ChartPoint> = () => ({})) =>
  values.map((value, index) => point(index, value, extra(index)));

const plain = (value: number) => String(value);

function chart(): HTMLElement {
  const container = document.createElement('div');
  document.body.append(container);
  return container;
}

const texts = (root: ParentNode, selector: string) => [...root.querySelectorAll(selector)].map(node => node.textContent ?? '');

test('a line chart draws one stepped line at the default width, with its value axis and dated x axis', () => {
  resetDom();
  const container = chart();
  renderLineChart(container, series([10, 12, 15, 14]), { format: plain, ratio: false, compact: false });
  const svg = container.querySelector('svg.tc')!;
  assert.equal(svg.getAttribute('width'), '640');
  assert.equal(svg.getAttribute('height'), '248');
  assert.equal(svg.getAttribute('viewBox'), '0 0 640 248');
  assert.ok(container.classList.contains('chart-interactive'));
  assert.equal(container.querySelectorAll('path.tc-line').length, 1);
  assert.match(container.querySelector('path.tc-line')!.getAttribute('d')!, /^M[\d.]+,[\d.]+H/);
  const ticks = texts(svg, 'text.tc-tick');
  assert.ok(ticks.length >= 3);
  assert.deepEqual(ticks.map(Number), [...ticks.map(Number)].sort((a, b) => a - b));
  assert.equal(svg.querySelectorAll('line.tc-base').length, 1);
  assert.ok(svg.querySelectorAll('line.tc-xtick').length > 0);
  assert.ok(svg.querySelectorAll('text.tc-label').length > 0);
  // A short, sparse series keeps a dot per commit, each a link to its commit.
  const links = [...svg.querySelectorAll('a.tc-point')];
  assert.deepEqual(links.map(link => link.getAttribute('href')), ['#/trends/c0', '#/trends/c1', '#/trends/c2', '#/trends/c3']);
  assert.equal(links[2]!.getAttribute('aria-label'), 'Commit 2: 15');
  assert.equal(svg.getAttribute('aria-label'), '4 commits; arrow keys move between them, Enter opens one');
  assert.equal(svg.getAttribute('tabindex'), '0');
  // Without a selected commit on the chart, the last value is labelled.
  assert.deepEqual(texts(svg, 'text.tc-value'), ['14']);
  assert.equal(container.querySelector('.tc-tip')!.hasAttribute('hidden'), true);
});

test('a compact chart is shorter and an explicit height wins', () => {
  resetDom();
  const compact = chart();
  renderLineChart(compact, series([1, 2]), { format: plain, ratio: false, compact: true });
  assert.equal(compact.querySelector('svg')!.getAttribute('height'), '200');
  const tall = chart();
  renderLineChart(tall, series([1, 2]), { format: plain, ratio: false, compact: true, height: 320 });
  assert.equal(tall.querySelector('svg')!.getAttribute('height'), '320');
});

test('the selected commit gets a larger filled dot and its value label; a partial inspection a dashed dot', () => {
  resetDom();
  const container = chart();
  renderLineChart(container, series([0.5, 0.52, 0.6], index => ({ current: index === 1, partial: index === 2 })),
    { format: value => `${Math.round(value * 100)}%`, ratio: true, compact: false });
  const current = container.querySelector('a.tc-point[aria-current="true"]')!;
  assert.equal(current.getAttribute('data-index'), '1');
  assert.equal(current.querySelector('circle')!.getAttribute('class'), 'tc-dot tc-dot-current');
  assert.equal(current.querySelector('circle')!.getAttribute('r'), '5');
  assert.deepEqual(texts(container, 'text.tc-value-current'), ['52%']);
  assert.ok(container.querySelector('a.tc-point[data-index="2"] circle')!.classList.contains('tc-dot-partial'));
  // A ratio scale ticks in percentages.
  assert.ok(texts(container, 'text.tc-tick').every(label => label.endsWith('%')));
});

test('a value label is left off where the page already shows the selected value, and the last value is labelled instead', () => {
  resetDom();
  const container = chart();
  renderLineChart(container, series([3, 4, 5], index => ({ current: index === 0 })),
    { format: plain, ratio: false, compact: false, labelCurrent: false });
  assert.deepEqual(texts(container, 'text.tc-value'), ['5']);
});

test('a long history keeps dots only for the selected commit, the last one and the flags', () => {
  resetDom();
  const values = Array.from({ length: 40 }, (_, index) => 100 + (index % 7));
  const container = chart();
  renderLineChart(container, series(values, index => ({ current: index === 10, flag: index === 3 ? 'best' : index === 6 ? 'worst' : undefined })),
    { format: plain, ratio: false, compact: false });
  const indices = [...container.querySelectorAll('a.tc-point')].map(link => link.getAttribute('data-index'));
  assert.deepEqual(indices, ['3', '6', '10', '39']);
  assert.equal(container.querySelectorAll('g.tc-flag-best').length, 1);
  assert.equal(container.querySelectorAll('g.tc-flag-worst').length, 1);
  assert.equal(container.querySelector('svg')!.getAttribute('aria-label'), '40 commits; arrow keys move between them, Enter opens one');
});

test('a single measurement draws no line, only its dot', () => {
  resetDom();
  const container = chart();
  renderLineChart(container, series([null, 7, null]), { format: plain, ratio: false, compact: false });
  assert.equal(container.querySelectorAll('path.tc-line').length, 0);
  assert.deepEqual([...container.querySelectorAll('a.tc-point')].map(link => link.getAttribute('data-index')), ['1']);
});

test('dashed profile lines are drawn only when asked for, never before the first point', () => {
  resetDom();
  const points = series([5, 6, 7, 8], index => ({ boundary: index === 0 || index === 2 ? 'changed' : index === 3 ? 'unavailable' : null }));
  const off = chart();
  renderLineChart(off, points, { format: plain, ratio: false, compact: false });
  assert.equal(off.querySelectorAll('[class^="tc-profile"]').length, 0);
  const on = chart();
  renderLineChart(on, points, { format: plain, ratio: false, compact: false, boundaries: true });
  assert.equal(on.querySelectorAll('line.tc-profile-changed').length, 1);
  assert.equal(on.querySelectorAll('line.tc-profile-unavailable').length, 1);
});

test('a companion series is drawn in grey on its own scale, labelled at the right from zero', () => {
  resetDom();
  const container = chart();
  renderLineChart(container, series([0.1, 0.12, 0.11]), { format: plain, ratio: true, compact: false,
    secondary: { values: [300, null, 900], format: value => `${value} min`, tickUnit: 60 } });
  assert.equal(container.querySelectorAll('path.tc-line-secondary').length, 1);
  const right = texts(container, 'text.tc-tick-secondary');
  assert.equal(right.length, container.querySelectorAll('text.tc-tick:not(.tc-tick-secondary)').length);
  assert.equal(right[0], '0');
  assert.ok(right.slice(1).every(label => /^\d+ min$/.test(label) && Number.parseInt(label) % 60 === 0));
});

test('a companion of the same unit is drawn in a middle tone on the main scale, which fits both lines', () => {
  resetDom();
  const container = chart();
  renderLineChart(container, series([100, 120, 150]), { format: plain, ratio: false, compact: false, shared: [null, 900, 1000] });
  assert.equal(container.querySelectorAll('path.tc-line-shared').length, 1);
  assert.equal(container.querySelectorAll('path.tc-line-secondary').length, 0);
  assert.equal(container.querySelectorAll('text.tc-tick-secondary').length, 0);
  const left = texts(container, 'text.tc-tick:not(.tc-tick-secondary)').map(Number);
  assert.ok(left[0]! <= 100 && left.at(-1)! >= 1000, left.join());
  // The grey line stays under the top grid line.
  const top = (path: string) => Math.min(...[...path.matchAll(/[MV](?:[\d.]+,)?([\d.]+)/g)].map(match => Number(match[1])));
  const grid = Math.min(...[...container.querySelectorAll('line.tc-grid, line.tc-base')].map(line => Number(line.getAttribute('y1'))));
  assert.ok(top(container.querySelector('path.tc-line-shared')!.getAttribute('d')!) >= grid);
});

test('a companion on the main scale and one on its own scale are drawn together, each scale fitting its lines', () => {
  resetDom();
  const container = chart();
  renderLineChart(container, series([100, 120, 150]), { format: plain, ratio: false, compact: false, shared: [800, 900, 1000],
    secondary: { values: [10, 20, 30], format: plain } });
  assert.deepEqual([...container.querySelectorAll('path.tc-line')].map(path => path.getAttribute('class')),
    ['tc-line tc-line-secondary', 'tc-line tc-line-shared', 'tc-line']);
  const left = texts(container, 'text.tc-tick:not(.tc-tick-secondary)').map(Number);
  assert.ok(left[0]! <= 100 && left.at(-1)! >= 1000, left.join());
  const right = texts(container, 'text.tc-tick-secondary').map(Number);
  assert.equal(right.length, left.length);
  assert.ok(right[0] === 0 && right.at(-1)! >= 30 && right.at(-1)! < 100, right.join());
});

test('a companion without measurements adds neither a line nor a scale', () => {
  resetDom();
  const container = chart();
  renderLineChart(container, series([1, 2, 3]), { format: plain, ratio: false, compact: false,
    secondary: { values: [null, null, null], format: plain } });
  assert.equal(container.querySelectorAll('path.tc-line-secondary').length, 0);
  assert.equal(container.querySelectorAll('text.tc-tick-secondary').length, 0);
});

test('points without commit times stand evenly under their own labels, as many as fit', () => {
  resetDom();
  const few = chart();
  renderLineChart(few, series([1, 2, 3], () => ({ time: null })), { format: plain, ratio: false, compact: false });
  assert.deepEqual(texts(few, 'text.tc-label'), ['P0', 'P1', 'P2']);
  assert.equal(few.querySelectorAll('line.tc-xtick').length, 0);
  const many = chart();
  renderLineChart(many, Array.from({ length: 120 }, (_, index) => point(index, index, { time: null, label: `Label ${index}` })),
    { format: plain, ratio: false, compact: false });
  const labels = texts(many, 'text.tc-label');
  assert.ok(labels.length > 1 && labels.length < 20);
  assert.equal(labels[0], 'Label 0');
  assert.equal(labels.at(-1), 'Label 119');
  const lone = chart();
  renderLineChart(lone, [point(0, 4, { time: null })], { format: plain, ratio: false, compact: false });
  assert.deepEqual(texts(lone, 'text.tc-label'), ['P0']);
});

test('commits at one moment share the middle of the axis, with no time ticks', () => {
  resetDom();
  const container = chart();
  renderLineChart(container, series([1, 2], index => ({ time: start, flag: index === 0 ? 'best' : undefined })),
    { format: plain, ratio: false, compact: false });
  const xs = [...container.querySelectorAll('a.tc-point circle')].map(dot => dot.getAttribute('cx'));
  assert.equal(xs.length, 2);
  assert.equal(xs[0], xs[1]);
  assert.equal(container.querySelectorAll('line.tc-xtick').length, 0);
});

test('the labelled value steps left of a flag beside it, or goes under the point when pushed far', () => {
  resetDom();
  // Many close commits: the flag on the commit before the last stands where the last value's label would be.
  const values = Array.from({ length: 30 }, (_, index) => index === 28 ? 50 : 20);
  const near = chart();
  renderLineChart(near, series(values, index => ({ flag: index === 28 ? 'worst' : index === 0 ? 'best' : undefined })),
    { format: value => `${value} things`, ratio: false, compact: false });
  const label = near.querySelector('text.tc-value')!;
  assert.equal(label.textContent, '20 things');
  assert.ok(['end', 'middle'].includes(label.getAttribute('text-anchor')!));
  // The selected commit on a flat line with a flag planted just before it: the label ends left of the pole.
  const flat = Array.from({ length: 30 }, () => 20);
  const beside = chart();
  renderLineChart(beside, series(flat, index => ({ current: index === 15, flag: index === 14 ? 'best' : undefined })),
    { format: value => `${value} long label text`, ratio: false, compact: false });
  const stepped = beside.querySelector('text.tc-value-current')!;
  const pole = beside.querySelector('a.tc-point[data-index="14"] circle')!;
  assert.equal(stepped.getAttribute('text-anchor'), 'end');
  assert.ok(Number(stepped.getAttribute('x')) < Number(pole.getAttribute('cx')));
  assert.ok(Number(stepped.getAttribute('y')) < Number(pole.getAttribute('cy')));
  // Flags in a row would push it far from its point: the label goes under the point, centred on it.
  const middle = chart();
  renderLineChart(middle, series(flat, index => ({ current: index === 15, flag: index === 14 || index === 12 ? 'best' : index === 13 ? 'worst' : undefined })),
    { format: value => `${value} long label text`, ratio: false, compact: false });
  const current = middle.querySelector('text.tc-value-current')!;
  assert.equal(current.textContent, '20 long label text');
  const dot = middle.querySelector('a.tc-point[data-index="15"] circle')!;
  assert.ok(Number(current.getAttribute('y')) > Number(dot.getAttribute('cy')));
  assert.equal(current.getAttribute('x'), dot.getAttribute('cx'));
  assert.equal(current.getAttribute('text-anchor'), 'middle');
});

test('a bar chart colours added and removed debt, marks no change and no measurement, and labels what fits', () => {
  resetDom();
  const container = chart();
  renderBarChart(container, series([null, 30, -45, 0, 120], index => ({ current: index === 4 })),
    { format: value => `${value} min`, compact: false, upIsWorse: true, boundaries: true });
  const svg = container.querySelector('svg')!;
  assert.ok(svg.classList.contains('tc-bars'));
  assert.equal(svg.querySelectorAll('rect.tc-bar').length, 3);
  assert.deepEqual([...svg.querySelectorAll('rect.tc-bar')].map(bar => bar.getAttribute('class')),
    ['tc-bar tc-bar-worse', 'tc-bar tc-bar-better', 'tc-bar tc-bar-worse tc-bar-current']);
  assert.equal(svg.querySelectorAll('line.tc-missing-mark').length, 1);
  assert.equal(svg.querySelectorAll('line.tc-zero-mark').length, 1);
  assert.deepEqual(texts(svg, 'text.tc-value'), ['30 min', '-45 min', '120 min']);
  assert.deepEqual(texts(svg, 'text.tc-value-current'), ['120 min']);
  // The zero line is the base of the scale and is labelled plainly.
  assert.ok(texts(svg, 'text.tc-tick').includes('0'));
  assert.equal(svg.querySelectorAll('line.tc-base').length, 1);
  assert.equal(svg.querySelectorAll('a.tc-point').length, 5);
});

test('a bar chart where up is good colours a rise green', () => {
  resetDom();
  const container = chart();
  renderBarChart(container, series([5, -5]), { format: plain, compact: true, upIsWorse: false, tickUnit: 1 });
  assert.deepEqual([...container.querySelectorAll('rect.tc-bar')].map(bar => bar.getAttribute('class')),
    ['tc-bar tc-bar-better', 'tc-bar tc-bar-worse']);
  assert.equal(container.querySelector('svg')!.getAttribute('height'), '200');
});

test('a dense bar chart draws only the bars that moved, the selected one, and keeps unlabelled the bars too narrow for words', () => {
  resetDom();
  const values = Array.from({ length: 200 }, (_, index) => index % 50 === 0 ? 600 : index === 120 ? null : 0);
  const container = chart();
  renderBarChart(container, series(values, index => ({ current: index === 120 })),
    { format: value => `${value} minutes of work`, compact: false, upIsWorse: true });
  assert.equal(container.querySelectorAll('rect.tc-bar').length, 4);
  assert.equal(container.querySelectorAll('line.tc-zero-mark').length, 0);
  assert.equal(container.querySelectorAll('line.tc-missing-mark').length, 1);
  assert.equal(container.querySelectorAll('text.tc-value').length, 0);
  assert.equal(container.querySelectorAll('a.tc-point').length, 200);
});

test('a kind chart draws a step line and dots per kind in its band, and its summary leads the keyboard help', () => {
  resetDom();
  const container = chart();
  const points = series([3, 4, 5], index => ({ current: index === 1 }));
  renderKindChart(container, points, [
    { name: 'OSI-approved', band: '0', values: [2, 3, 3] },
    { name: 'Other', band: '2', values: [null, null, 1] },
    { name: 'Unknown', band: 'none', values: [null, null, null] },
  ], { format: plain, compact: false, summary: 'Checked dependencies by license kind' });
  const svg = container.querySelector('svg.tc')!;
  assert.ok(svg.classList.contains('tc-kinds'));
  assert.equal(svg.getAttribute('role'), 'group');
  assert.equal(svg.getAttribute('aria-label'), 'Checked dependencies by license kind. 3 commits; arrow keys move between them, Enter opens one');
  assert.deepEqual([...svg.querySelectorAll('path.tc-kind-line')].map(line => line.getAttribute('data-band')), ['0']);
  const dots = [...svg.querySelectorAll('circle.tc-kind-dot')];
  assert.deepEqual(dots.map(dot => dot.getAttribute('data-band')), ['0', '0', '0', '2']);
  assert.deepEqual(dots.map(dot => dot.getAttribute('r')), ['3.5', '5', '3.5', '3.5']);
  assert.ok(dots[1]!.classList.contains('tc-dot-current'));
  // No hover dot sits on a kind chart's lines.
  assert.equal(svg.querySelectorAll('a.tc-point').length, 3);
});

test('a long kind chart keeps dots for the selected and last inspection and a lone measurement only', () => {
  resetDom();
  const container = chart();
  const length = 40;
  const points = Array.from({ length }, (_, index) => point(index, 5, { current: index === 20 }));
  renderKindChart(container, points, [
    { name: 'OSI-approved', band: '0', values: Array.from({ length }, () => 5) },
    { name: 'Other', band: '2', values: Array.from({ length }, (_, index) => index === 7 ? 1 : null) },
  ], { format: plain, compact: true, summary: 'Kinds' });
  assert.deepEqual([...container.querySelectorAll('a.tc-point')].map(link => link.getAttribute('data-index')), ['7', '20', '39']);
});

test('an empty chart draws its axes but takes no keyboard focus', () => {
  resetDom();
  const container = chart();
  renderLineChart(container, [], { format: plain, ratio: true, compact: false });
  const svg = container.querySelector('svg')!;
  assert.equal(svg.hasAttribute('tabindex'), false);
  assert.deepEqual(texts(svg, 'text.tc-tick'), [0, 0.5, 1].map(value => new Intl.NumberFormat(undefined, { style: 'percent' }).format(value)));
});

test('round steps and ticks cover the data with a margin', () => {
  assert.equal(niceStep(0), 1);
  assert.equal(niceStep(3), 5);
  assert.equal(niceStep(0.18), 0.2);
  assert.equal(niceStep(2.2), 2.5);
  assert.equal(niceStep(70), 100);
  assert.deepEqual(niceTicks([], false, 4), [0, 1]);
  const ticks = niceTicks([12, 47], false, 4);
  assert.ok(ticks[0]! <= 12 && ticks.at(-1)! >= 47);
  assert.ok(ticks.every(Number.isInteger));
  // A flat ratio still spans two percentage points, and never goes past 100%.
  const flat = niceTicks([0.995, 0.995], true, 4);
  assert.ok(flat.at(-1)! <= 1 && flat[0]! < 0.995);
  // Values below zero keep their room under it.
  assert.ok(niceTicks([-30, 10], false, 4)[0]! <= -30);
});
