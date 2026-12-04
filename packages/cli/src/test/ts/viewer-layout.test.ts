import { resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { element } from '@repometry/report/internal/html/app/viewer-dom.js';
import { breadcrumbs, liftToTitle, splitter, stickToFit } from '@repometry/report/internal/html/app/viewer-layout.js';

// happy-dom does no layout: the tests give the boxes the module measures, and drive the resize observer by hand.
type Box = Partial<DOMRect>;
const rect = (box: Box): DOMRect => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, ...box, toJSON: () => ({}) }) as DOMRect;
const boxOf = (node: Element, box: () => Box) => Object.defineProperty(node, 'getBoundingClientRect', { value: () => rect(box()), configurable: true });
const sizeOf = (node: Element, name: 'clientWidth' | 'offsetHeight' | 'offsetWidth', value: number) =>
  Object.defineProperty(node, name, { value, configurable: true });

const observers: { callback: () => void; observed: Element[]; disconnected: boolean }[] = [];
const OriginalObserver = globalThis.ResizeObserver;
const originalFrame = globalThis.requestAnimationFrame;
const originalRange = Object.getOwnPropertyDescriptor(Range.prototype, 'getBoundingClientRect');

class FakeObserver {
  readonly state: { callback: () => void; observed: Element[]; disconnected: boolean };
  constructor(callback: () => void) {
    this.state = { callback, observed: [], disconnected: false };
    observers.push(this.state);
  }
  observe(target: Element): void { this.state.observed.push(target); }
  unobserve(): void {}
  disconnect(): void { this.state.disconnected = true; }
}

const frames: FrameRequestCallback[] = [];
function frame(): void {
  for (const callback of frames.splice(0)) callback(0);
}

beforeEach(() => {
  resetDom();
  frames.length = 0;
  globalThis.requestAnimationFrame = callback => frames.push(callback);
  observers.length = 0;
  (globalThis as Record<string, unknown>).ResizeObserver = FakeObserver;
});

afterEach(() => {
  (globalThis as Record<string, unknown>).ResizeObserver = OriginalObserver;
  globalThis.requestAnimationFrame = originalFrame;
  if (originalRange) Object.defineProperty(Range.prototype, 'getBoundingClientRect', originalRange);
});

/** A page section with its title, and a list and side panel split by the handle. */
function page() {
  const section = element('section');
  const title = element('h2', '', 'Metrics');
  const split = element('div', 'fx-split');
  const main = element('div', 'fx-main');
  const aside = element('aside', 'fx-aside');
  aside.append(element('h2', '', 'Summary'));
  section.append(title, split);
  document.body.append(section);
  sizeOf(split, 'clientWidth', 1000);
  boxOf(split, () => ({ right: 1100, top: 100 }));
  // The panel is as wide as the splitter last made it.
  boxOf(aside, () => ({ width: parseFloat(split.style.getPropertyValue('--aside')) || 320 }));
  split.append(main);
  const handle = splitter(split);
  split.append(handle, aside);
  return { section, title, split, aside, handle };
}

const key = (target: HTMLElement, name: string) => {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event.defaultPrevented;
};

test('the splitter is a focusable vertical separator that says how to use it', () => {
  const { handle } = page();
  assert.equal(handle.getAttribute('role'), 'separator');
  assert.equal(handle.getAttribute('aria-orientation'), 'vertical');
  assert.equal(handle.getAttribute('aria-label'), 'Resize the side panel');
  assert.equal(handle.title, 'Drag to resize; double-click to reset');
  assert.equal(handle.tabIndex, 0);
});

test('arrow keys widen and narrow the side panel and remember the width', () => {
  const { split, handle } = page();
  assert.equal(key(handle, 'ArrowLeft'), true);
  assert.equal(split.style.getPropertyValue('--aside'), '344px');
  assert.equal(handle.getAttribute('aria-valuenow'), '344');
  assert.equal(localStorage.getItem('repometry.aside'), '344');
  key(handle, 'ArrowRight');
  key(handle, 'ArrowRight');
  assert.equal(split.style.getPropertyValue('--aside'), '296px');
  assert.equal(key(handle, 'Enter'), false);
});

test('the side panel stays between its minimum and a little over half the page', () => {
  const { split, handle } = page();
  split.style.setProperty('--aside', '540px');
  key(handle, 'ArrowLeft');
  assert.equal(split.style.getPropertyValue('--aside'), '550px');
  split.style.setProperty('--aside', '230px');
  key(handle, 'ArrowRight');
  assert.equal(split.style.getPropertyValue('--aside'), '224px');
});

test('a double click restores the default width and forgets the remembered one', () => {
  const { split, handle } = page();
  key(handle, 'ArrowLeft');
  handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  assert.equal(split.style.getPropertyValue('--aside'), '');
  assert.equal(localStorage.getItem('repometry.aside'), null);
});

test('a remembered width is applied when the viewer opens again', () => {
  localStorage.setItem('repometry.aside', '400');
  const { split } = page();
  frame();
  assert.equal(split.style.getPropertyValue('--aside'), '400px');
});

test('dragging the handle sizes the panel from the right edge and saves the width on release', () => {
  const { split, handle } = page();
  let captured: number | undefined;
  Object.defineProperty(handle, 'setPointerCapture', { value: (id: number) => { captured = id; }, configurable: true });
  const pointer = (type: string, clientX = 0) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX }) as MouseEvent & { pointerId: number };
    Object.defineProperty(event, 'pointerId', { value: 7 });
    handle.dispatchEvent(event);
    return event;
  };
  assert.equal(pointer('pointerdown', 780).defaultPrevented, true);
  assert.equal(captured, 7);
  assert.ok(split.classList.contains('fx-resizing'));
  pointer('pointermove', 700);
  assert.equal(split.style.getPropertyValue('--aside'), '400px');
  pointer('pointerup');
  assert.equal(split.classList.contains('fx-resizing'), false);
  assert.equal(localStorage.getItem('repometry.aside'), '400');
  // Released: moving no longer resizes.
  pointer('pointermove', 600);
  assert.equal(split.style.getPropertyValue('--aside'), '400px');
  pointer('pointerdown', 780);
  pointer('pointercancel');
  assert.equal(split.classList.contains('fx-resizing'), false);
});

test('a panel without a side column measures the default width', () => {
  const split = element('div');
  sizeOf(split, 'clientWidth', 1000);
  document.body.append(split);
  const handle = splitter(split);
  split.append(handle);
  key(handle, 'ArrowLeft');
  assert.equal(split.style.getPropertyValue('--aside'), '344px');
});

test('a side column that fits the window sticks under its top edge, a taller one sticks at its bottom', () => {
  const split = element('div');
  const aside = element('aside', 'fx-aside');
  split.append(aside);
  document.body.append(split);
  sizeOf(aside, 'offsetHeight', 300);
  stickToFit(split);
  frame();
  assert.equal(aside.style.getPropertyValue('--stick'), '16px');
  const observer = observers.at(-1)!;
  assert.deepEqual(observer.observed, [aside]);
  sizeOf(aside, 'offsetHeight', 1000);
  observer.callback();
  assert.equal(aside.style.getPropertyValue('--stick'), `${Math.round(innerHeight - 1000 - 16)}px`);
  sizeOf(aside, 'offsetHeight', 200);
  window.dispatchEvent(new Event('resize'));
  assert.equal(aside.style.getPropertyValue('--stick'), '16px');
  // A page that left the document stops measuring.
  split.remove();
  observer.callback();
  assert.equal(observer.disconnected, true);
  sizeOf(aside, 'offsetHeight', 1000);
  window.dispatchEvent(new Event('resize'));
  assert.equal(aside.style.getPropertyValue('--stick'), '16px');
});

test('a split with no side column has nothing to stick', () => {
  const split = element('div');
  document.body.append(split);
  stickToFit(split);
  frame();
  assert.equal(observers.at(-1)!.observed.length, 0);
  window.dispatchEvent(new Event('resize'));
});

/** A two-column page whose title baseline and side heading are placed by the test. */
function liftedPage(columns: string) {
  const section = element('section');
  const title = element('h2', '', 'Hotspots');
  const split = element('div');
  const rank = element('div', 'fx-rank');
  const heading = element('h2', '', 'By changes');
  rank.append(heading);
  split.append(element('div'), rank);
  section.append(title, split);
  document.body.append(section);
  split.style.gridTemplateColumns = columns;
  split.style.paddingTop = '8px';
  split.style.borderTopWidth = '1px';
  boxOf(split, () => ({ top: 200 }));
  boxOf(rank, () => ({ top: 200 }));
  const tops = new Map<Node, number>([[title, 100], [heading, 210]]);
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
    configurable: true,
    value(this: Range) { const top = tops.get(this.startContainer) ?? 0; return rect({ top, bottom: top + 20, height: 20 }); },
  });
  return { section, split, tops, title, heading };
}

test('a side heading is raised to stand on the page title baseline, and lowered again when the page above it grows', () => {
  const { split, tops, title } = liftedPage('1fr 320px');
  liftToTitle(split, ':scope > .fx-rank h2');
  frame();
  // Grid content top 209, heading baseline 10+16 inside its column, title baseline 116: lift 209 + 26 - 116.
  assert.equal(split.style.getPropertyValue('--lift'), '119px');
  const observer = observers.at(-1)!;
  assert.equal(observer.observed[0]!.tagName, 'SECTION');
  tops.set(title, 300);
  observer.callback();
  assert.equal(split.style.getPropertyValue('--lift'), '0px');
  split.closest('section')!.remove();
  observer.callback();
  assert.equal(observer.disconnected, true);
});

test('one column on a narrow screen has no lift', () => {
  const { split } = liftedPage('1fr');
  split.style.setProperty('--lift', '40px');
  liftToTitle(split, ':scope > .fx-rank h2');
  frame();
  assert.equal(split.style.getPropertyValue('--lift'), '');
});

test('a split outside a titled section has no lift and watches its parent', () => {
  const holder = element('div');
  const split = element('div');
  holder.append(split);
  document.body.append(holder);
  liftToTitle(split, ':scope > .fx-aside h2');
  frame();
  assert.equal(split.style.getPropertyValue('--lift'), '');
  assert.equal(observers.at(-1)!.observed[0], holder);
});

test('breadcrumbs link each folder above the current one and hide at the root', () => {
  const navigation = { href: (view: string, options?: { directory?: string }) => `#${view}?dir=${options?.directory ?? ''}` };
  const trail = breadcrumbs('metrics', navigation, 'src/app/views');
  assert.equal(trail.getAttribute('aria-label'), 'Folder path');
  assert.equal(trail.hidden, false);
  const items = [...trail.querySelectorAll('li')];
  assert.deepEqual(items.map(item => item.textContent), ['repo', 'src', 'app', 'views']);
  assert.deepEqual([...trail.querySelectorAll('a')].map(anchor => anchor.getAttribute('href')), ['#metrics?dir=', '#metrics?dir=src', '#metrics?dir=src/app']);
  assert.equal(items.at(-1)!.getAttribute('aria-current'), 'location');
  assert.equal(items.at(-1)!.querySelector('a'), null);
  const root = breadcrumbs('hotspots', navigation, '');
  assert.equal(root.hidden, true);
  assert.deepEqual([...root.querySelectorAll('li')].map(item => [item.textContent, item.getAttribute('aria-current')]), [['repo', 'location']]);
});
