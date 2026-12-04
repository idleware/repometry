import { resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { copyIcon, copyOnClick, copyPathButton } from '@repometry/report/internal/html/app/viewer-copy.js';
import { element } from '@repometry/report/internal/html/app/viewer-dom.js';

const nav = navigator as unknown as Record<string, unknown>;
const original = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(navigator), 'clipboard');
let written: string[] = [];

function useClipboard(clipboard: { writeText(text: string): Promise<void> } | undefined): void {
  Object.defineProperty(nav, 'clipboard', { value: clipboard, configurable: true });
}

const settle = () => new Promise(resolve => setImmediate(resolve));

beforeEach(() => {
  resetDom();
  written = [];
  useClipboard({ writeText: async text => { written.push(text); } });
});

afterEach(() => {
  delete nav.clipboard;
  if (original) Object.defineProperty(Object.getPrototypeOf(navigator), 'clipboard', original);
});

test('the copy button names what it copies and carries the copy glyph', () => {
  const button = copyPathButton('src/app/main.ts', () => element('span'));
  assert.equal(button.type, 'button');
  assert.equal(button.getAttribute('aria-label'), 'Copy path');
  assert.equal(button.title, 'Copy path: src/app/main.ts');
  assert.equal(button.querySelector('svg')!.getAttribute('aria-hidden'), 'true');
  assert.equal(button.querySelector('[role=status]')!.textContent, '');
});

test('a click copies the path and announces it, and the check fades after a moment', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const button = copyPathButton('src/app/main.ts', () => element('span'));
  document.body.append(button);
  button.click();
  await settle();
  assert.deepEqual(written, ['src/app/main.ts']);
  assert.ok(button.classList.contains('fx-copied'));
  assert.equal(button.querySelector('[role=status]')!.textContent, 'Path copied');
  t.mock.timers.tick(1500);
  assert.equal(button.classList.contains('fx-copied'), false);
  assert.equal(button.querySelector('[role=status]')!.textContent, '');
});

test('a second click restarts the fade instead of ending it early', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const button = element('button');
  const events: string[] = [];
  copyOnClick(button, () => 'text', { copied: () => events.push('copied'), reset: () => events.push('reset'), refused: () => events.push('refused') });
  button.click();
  await settle();
  t.mock.timers.tick(900);
  button.click();
  await settle();
  t.mock.timers.tick(600);
  assert.deepEqual(events, ['copied', 'copied']);
  t.mock.timers.tick(900);
  assert.deepEqual(events, ['copied', 'copied', 'reset']);
});

test('where the browser has no clipboard, the path is put on the page and selected for a manual copy', async () => {
  useClipboard(undefined);
  const shown = element('code', '', 'src/app/main.ts');
  document.body.append(shown);
  const button = copyPathButton('src/app/main.ts', () => shown);
  button.click();
  await settle();
  assert.equal(button.querySelector('[role=status]')!.textContent, 'Path selected. Press your copy shortcut.');
  assert.equal(window.getSelection()?.toString(), 'src/app/main.ts');
  assert.equal(button.classList.contains('fx-copied'), false);
});

test('a clipboard that refuses the write falls back the same way', async () => {
  useClipboard({ writeText: async () => { throw new Error('Denied'); } });
  const events: string[] = [];
  const button = element('button');
  copyOnClick(button, () => 'text', { copied: () => events.push('copied'), reset: () => {}, refused: () => events.push('refused') });
  button.click();
  await settle();
  assert.deepEqual(events, ['refused']);
});

test('the copy glyph draws two sheets and the check', () => {
  const svg = copyIcon();
  assert.equal(svg.getAttribute('viewBox'), '0 0 16 16');
  assert.equal(svg.querySelectorAll('.fx-copy-sheets').length, 2);
  assert.equal(svg.querySelectorAll('.fx-copy-check').length, 1);
  assert.equal(svg.querySelector('rect')!.getAttribute('rx'), '1.5');
});
