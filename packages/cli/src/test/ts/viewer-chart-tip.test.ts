import { resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChartPoint } from '@repometry/report/internal/html/app/viewer-chart.js';

// A resize observer the test can drive: happy-dom does no layout, so it never reports a width by itself.
type Resized = (entries: { target: Element; contentRect: { width: number } }[]) => void;
let resized: Resized = () => {};
const observedTargets: Element[] = [];
(globalThis as Record<string, unknown>).ResizeObserver = class {
  constructor(callback: Resized) { resized = callback; }
  observe(target: Element): void { observedTargets.push(target); }
  unobserve(): void {}
  disconnect(): void {}
};
const { renderBarChart, renderKindChart, renderLineChart } = await import('@repometry/report/internal/html/app/viewer-chart.js');

const day = 86_400_000;
const start = Date.UTC(2026, 0, 5, 12);
const width = 640;

function point(index: number, value: number | null, extra: Partial<ChartPoint> = {}): ChartPoint {
  return {
    value, label: `P${index}`, title: `Commit ${index}`, href: `#/trends/c${index}`, current: false, partial: false,
    time: start + index * day,
    tip: { heading: `Day ${index}`, commit: `c${index}`, value: value === null ? 'No measurement' : `${value} smells`, notes: [] },
    ...extra,
  };
}

const box = (left: number, w: number) => ({ left, right: left + w, top: 0, bottom: 248, width: w, height: 248, x: left, y: 0, toJSON() {} }) as DOMRect;

/** A rendered line chart whose SVG reports the size it is drawn at, so pointer positions map to plot positions. */
function lineChart(points: readonly ChartPoint[], kind: 'line' | 'bars' = 'line') {
  const container = document.createElement('div');
  document.body.append(container);
  if (kind === 'bars') renderBarChart(container, points, { format: String, compact: false, upIsWorse: true });
  else renderLineChart(container, points, { format: String, ratio: false, compact: false });
  const svg = container.querySelector('svg')!;
  svg.getBoundingClientRect = () => box(0, width);
  const tip = container.querySelector<HTMLDivElement>('.tc-tip')!;
  const guide = svg.querySelector('line.tc-guide')!;
  const hoverDot = svg.querySelector('circle.tc-hover-dot')!;
  /** Where the point at this index stands on the plot, as the guide line shows it once the point is shown. */
  const xOf = (index: number) => Number(svg.querySelector(`a.tc-point[data-index="${index}"] circle`)!.getAttribute('cx'));
  return { container, svg, tip, guide, hoverDot, xOf };
}

const move = (target: Element, clientX: number) => target.dispatchEvent(new PointerEvent('pointermove', { clientX, bubbles: true }));
const key = (target: Element, name: string) => {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
};
const cards = (tip: Element) => [...tip.querySelectorAll('.tc-tip-entry')];

test('hovering the chart shows the nearest commit on the card, with the guide line and the hover dot on it', () => {
  resetDom();
  const { svg, tip, guide, hoverDot, xOf } = lineChart([point(0, 4), point(1, 6), point(2, 5)]);
  assert.equal(guide.getAttribute('visibility'), 'hidden');
  move(svg, xOf(1) + 3);
  assert.equal(tip.hidden, false);
  assert.equal(cards(tip).length, 1);
  const card = cards(tip)[0]!;
  assert.equal(card.tagName, 'A');
  assert.equal(card.getAttribute('href'), '#/trends/c1');
  assert.equal(card.querySelector('strong')!.textContent, 'Day 1');
  assert.equal(card.querySelector('code')!.textContent, 'c1');
  assert.equal(card.querySelector('.tc-tip-value')!.textContent, '6 smells');
  assert.equal(tip.classList.contains('tc-tip-held'), false);
  assert.equal(guide.getAttribute('visibility'), 'visible');
  assert.equal(Number(guide.getAttribute('x1')), xOf(1));
  assert.ok(svg.querySelector('a.tc-point[data-index="1"]')!.classList.contains('is-active'));
  // The point draws its own dot, so the hover dot stays hidden.
  assert.equal(hoverDot.getAttribute('visibility'), 'hidden');
  // Moving within the same commit changes nothing; leaving the chart hides the card and the guide.
  move(svg, xOf(1) - 2);
  assert.equal(cards(tip)[0]!.getAttribute('href'), '#/trends/c1');
  svg.dispatchEvent(new PointerEvent('pointerleave', { relatedTarget: document.body }));
  assert.equal(tip.hidden, true);
  assert.equal(guide.getAttribute('visibility'), 'hidden');
  assert.equal(svg.querySelectorAll('.is-active').length, 0);
});

test('the card shows the commit subject, the change, the flag and the notes; an unchanged value says no change', () => {
  resetDom();
  const points = [
    point(0, 4),
    point(1, 6, { flag: 'worst', tip: { heading: 'Day 1', commit: 'c1', subject: 'Add the parser', value: '6 smells',
      change: { text: '+2', direction: 'worse' }, notes: ['Partial inspection'] } }),
    point(2, 6, { href: '', tip: { heading: 'Day 2', commit: 'c2', value: '6 smells', change: { text: 'No change', direction: 'same' }, notes: [] } }),
  ];
  const { svg, tip, xOf } = lineChart(points);
  move(svg, xOf(1));
  const card = cards(tip)[0]!;
  assert.equal(card.querySelector('.tc-tip-subject')!.textContent, 'Add the parser');
  const change = card.querySelector<HTMLElement>('.tc-tip-change')!;
  assert.equal(change.textContent, '+2');
  assert.equal(change.dataset.direction, 'worse');
  assert.equal(card.querySelector('.tc-tip-flag')!.textContent, 'Worst of the shown inspections');
  assert.ok(card.querySelector('.tc-tip-flag svg.tc-flag-worst'));
  assert.deepEqual([...card.querySelectorAll('.tc-tip-note')].map(note => note.textContent), ['Partial inspection']);
  // A commit without a link is a plain card; a single commit still names an unchanged value.
  move(svg, xOf(2));
  const plain = cards(tip)[0]!;
  assert.equal(plain.tagName, 'DIV');
  assert.equal(plain.querySelector('.tc-tip-change')!.textContent, 'No change');
});

test('commits at one point are listed newest first on a card that takes the pointer, unchanged values unsaid', () => {
  resetDom();
  const same = (index: number, value: number) => point(index, value, { time: start + 3 * day,
    tip: { heading: `Day ${index}`, commit: `c${index}`, value: `${value} smells`, change: { text: 'No change', direction: 'same' }, notes: [] } });
  // Flags give the commits their own dots, which show where each stands.
  const { svg, tip, xOf } = lineChart([point(0, 1, { flag: 'best' }), same(1, 2), { ...same(2, 2), flag: 'worst' },
    point(3, 5, { time: start + 9 * day })]);
  move(svg, xOf(0));
  assert.equal(cards(tip).length, 1);
  move(svg, xOf(2));
  assert.deepEqual(cards(tip).map(card => card.querySelector('code')!.textContent), ['c2', 'c1']);
  assert.ok(tip.classList.contains('tc-tip-held'));
  assert.equal(tip.querySelectorAll('.tc-tip-change').length, 0);
});

test('a crowded point lists fifty commits and counts the rest', () => {
  resetDom();
  const points = Array.from({ length: 53 }, (_, index) => point(index, index, { time: start }));
  const { svg, tip } = lineChart(points);
  move(svg, width / 2);
  assert.equal(cards(tip).length, 50);
  assert.equal(cards(tip)[0]!.querySelector('code')!.textContent, 'c52');
  assert.equal(tip.lastElementChild!.textContent, '3 more commits at this point');
});

test('the card opens to the right of the pointer and flips left near the right edge, keeping its side while it fits', () => {
  resetDom();
  const points = Array.from({ length: 6 }, (_, index) => point(index, index + 1));
  const { svg, tip, xOf } = lineChart(points);
  Object.defineProperty(tip, 'offsetWidth', { value: 200, configurable: true });
  Object.defineProperty(tip, 'offsetHeight', { value: 80, configurable: true });
  move(svg, xOf(0));
  assert.equal(tip.style.left, `${xOf(0) + 14}px`);
  move(svg, xOf(5));
  assert.equal(tip.style.left, `${Number((xOf(5) - 14 - 200).toFixed(4))}px`);
  // Back near the middle, the card stays on the left while it fits there.
  move(svg, xOf(3));
  assert.equal(tip.style.left, `${Number((xOf(3) - 14 - 200).toFixed(4))}px`);
  assert.ok(Number.parseFloat(tip.style.top) >= 0);
});

test('a pointer heading for a held card does not switch commits at once, and reaching the card keeps it', async () => {
  resetDom();
  const pair = (index: number) => point(index, index, { time: start + day });
  const { svg, tip, xOf } = lineChart([pair(0), { ...pair(1), flag: 'best' }, point(2, 5, { time: start + 2 * day, flag: 'worst' }),
    point(3, 6, { time: start + 3 * day })]);
  move(svg, xOf(1) - 1);
  assert.ok(tip.classList.contains('tc-tip-held'));
  // The card stands to the right; the pointer moves right towards it, over the next commit.
  tip.getBoundingClientRect = () => box(600, 200);
  move(svg, xOf(2));
  assert.deepEqual(cards(tip).map(card => card.querySelector('code')!.textContent), ['c1', 'c0']);
  tip.dispatchEvent(new PointerEvent('pointerenter'));
  await new Promise(resolve => setTimeout(resolve, 260));
  assert.deepEqual(cards(tip).map(card => card.querySelector('code')!.textContent), ['c1', 'c0']);
  // Leaving the card back onto the chart keeps it; leaving it elsewhere hides it.
  tip.dispatchEvent(new PointerEvent('pointerleave', { relatedTarget: svg }));
  assert.equal(tip.hidden, false);
  svg.dispatchEvent(new PointerEvent('pointerleave', { relatedTarget: tip }));
  assert.equal(tip.hidden, false);
  tip.dispatchEvent(new PointerEvent('pointerleave', { relatedTarget: document.body }));
  assert.equal(tip.hidden, true);
  // Without entering the card, the switch happens after a moment.
  move(svg, xOf(1) - 1);
  move(svg, xOf(2));
  assert.equal(cards(tip)[0]!.querySelector('code')!.textContent, 'c1');
  await new Promise(resolve => setTimeout(resolve, 260));
  assert.equal(cards(tip)[0]!.querySelector('code')!.textContent, 'c2');
});

test('the keyboard steps through commits from the selected one, and Enter opens the commit', () => {
  resetDom();
  const points = [point(0, 1), point(1, 2, { current: true }), point(2, 3), point(3, 4)];
  const { svg, tip } = lineChart(points);
  assert.equal(svg.getAttribute('aria-keyshortcuts'), 'ArrowLeft ArrowRight Home End Enter');
  svg.dispatchEvent(new FocusEvent('focus'));
  const shown = () => cards(tip)[0]!.querySelector('code')!.textContent;
  assert.equal(shown(), 'c1');
  const right = key(svg, 'ArrowRight');
  assert.equal(right.defaultPrevented, true);
  assert.equal(shown(), 'c2');
  key(svg, 'End');
  assert.equal(shown(), 'c3');
  key(svg, 'ArrowRight');
  assert.equal(shown(), 'c3');
  key(svg, 'Home');
  assert.equal(shown(), 'c0');
  key(svg, 'ArrowLeft');
  assert.equal(shown(), 'c0');
  assert.equal(key(svg, 'a').defaultPrevented, false);
  key(svg, 'Enter');
  assert.equal(location.hash, '#/trends/c0');
  svg.dispatchEvent(new FocusEvent('focusout'));
  assert.equal(tip.hidden, true);
  // With nothing shown, an arrow starts from the newest commit and Enter does nothing.
  key(svg, 'Enter');
  assert.equal(location.hash, '#/trends/c0');
  key(svg, 'ArrowLeft');
  assert.equal(shown(), 'c2');
});

test('focus without a selected commit shows the newest, and a focused point link shows its own commit', () => {
  resetDom();
  const { svg, tip } = lineChart([point(0, 1), point(1, 2), point(2, 3)]);
  svg.dispatchEvent(new FocusEvent('focus'));
  assert.equal(cards(tip)[0]!.querySelector('code')!.textContent, 'c2');
  svg.querySelector('a.tc-point[data-index="0"]')!.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
  assert.equal(cards(tip)[0]!.querySelector('code')!.textContent, 'c0');
  // Focus on the chart itself, not a point, keeps the card as it is.
  svg.dispatchEvent(new FocusEvent('focusin'));
  assert.equal(cards(tip)[0]!.querySelector('code')!.textContent, 'c0');
});

test('a click on the plot opens the nearest commit; a click on a point is left to its link', () => {
  resetDom();
  const { svg, xOf } = lineChart([point(0, 1), point(1, 2), point(2, 3)]);
  svg.dispatchEvent(new MouseEvent('click', { clientX: xOf(1) + 5, bubbles: true }));
  assert.equal(location.hash, '#/trends/c1');
  svg.querySelector('a.tc-point[data-index="2"] circle')!.dispatchEvent(new MouseEvent('click', { clientX: xOf(2), bubbles: true }));
  assert.equal(location.hash, '#/trends/c1');
});

test('the hover dot marks a commit the line draws no dot for, but never sits on a bar', () => {
  resetDom();
  const values = Array.from({ length: 30 }, (_, index) => index);
  const { svg, hoverDot } = lineChart(values.map(value => point(value, value)));
  svg.dispatchEvent(new FocusEvent('focus'));
  key(svg, 'Home');
  assert.equal(hoverDot.getAttribute('visibility'), 'visible');
  assert.ok(Number(hoverDot.getAttribute('cx')) > 0);
  key(svg, 'End');
  assert.equal(hoverDot.getAttribute('visibility'), 'hidden');
  const bars = lineChart(values.map(value => point(value, value - 10)), 'bars');
  bars.svg.dispatchEvent(new FocusEvent('focus'));
  key(bars.svg, 'Home');
  assert.equal(bars.hoverDot.getAttribute('visibility'), 'hidden');
  assert.equal(bars.tip.hidden, false);
});

test('a commit without a value shows its card but no hover dot', () => {
  resetDom();
  const { svg, tip, hoverDot } = lineChart([point(0, 1), point(1, null), point(2, 3)]);
  svg.dispatchEvent(new FocusEvent('focus'));
  key(svg, 'ArrowLeft');
  assert.equal(cards(tip)[0]!.querySelector('.tc-tip-value')!.textContent, 'No measurement');
  assert.equal(hoverDot.getAttribute('visibility'), 'hidden');
});

test('a chart redraws at its new width when its container is resized, and only then', () => {
  resetDom();
  const container = document.createElement('div');
  document.body.append(container);
  renderKindChart(container, [point(0, 1), point(1, 2)], [{ name: 'OSI-approved', band: '0', values: [1, 2] }],
    { format: String, compact: false, summary: 'Kinds' });
  assert.ok(observedTargets.includes(container));
  const first = container.querySelector('svg')!;
  resized([{ target: container, contentRect: { width: 0 } }, { target: document.body, contentRect: { width: 500 } }]);
  assert.equal(container.querySelector('svg'), first);
  resized([{ target: container, contentRect: { width: 900.4 } }]);
  const svg = container.querySelector('svg')!;
  assert.notEqual(svg, first);
  assert.equal(svg.getAttribute('width'), '900');
  assert.match(svg.getAttribute('aria-label')!, /^Kinds\. 2 commits/);
  resized([{ target: container, contentRect: { width: 900 } }]);
  assert.equal(container.querySelector('svg'), svg);
});
