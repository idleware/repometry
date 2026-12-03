import { loadShell, resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { basename, byId, collator, contains, count, element, externalLink, fact, inside, link, notice, parentPath, percent, quantity,
  scrollableTable, store, stored, svgElement } from '@repometry/report/internal/html/app/viewer-dom.js';

beforeEach(() => resetDom());

test('elements carry their class and text only when given', () => {
  const plain = element('div');
  assert.equal(plain.className, '');
  assert.equal(plain.textContent, '');
  const named = element('span', 'tag', 'v1.0');
  assert.equal(named.className, 'tag');
  assert.equal(named.textContent, 'v1.0');
  assert.equal(svgElement('path').namespaceURI, 'http://www.w3.org/2000/svg');
});

test('a link points where it says, and an external one opens a new tab without handing it the page', () => {
  const inner = link('#metrics?sha=abc', 'Metrics', 'text-link');
  assert.equal(inner.getAttribute('href'), '#metrics?sha=abc');
  assert.equal(inner.textContent, 'Metrics');
  assert.equal(inner.className, 'text-link');
  assert.equal(inner.target, '');
  const outer = externalLink('https://example.org/advisory', 'GHSA-1234');
  assert.equal(outer.href, 'https://example.org/advisory');
  assert.equal(outer.target, '_blank');
  assert.equal(outer.rel, 'noopener noreferrer');
});

test('a fact is a term and its value, with a quieter context line only when there is one', () => {
  const pair = fact('Files', '1,204', 'of 1,300 found');
  assert.deepEqual([...pair.children].map(node => [node.tagName, node.textContent]), [['DT', 'Files'], ['DD', '1,204'], ['DD', 'of 1,300 found']]);
  assert.equal(pair.lastElementChild!.className, 'fx-note');
  assert.equal(fact('Files', '3').children.length, 2);
});

test('a scrollable table is a named region reachable from the keyboard', () => {
  const table = element('table');
  const region = scrollableTable(table, 'Packages');
  assert.equal(region.getAttribute('role'), 'region');
  assert.equal(region.getAttribute('aria-label'), 'Packages');
  assert.equal(region.tabIndex, 0);
  assert.equal(region.firstElementChild, table);
});

test('numbers read with separators, a dash for no value, and nouns agree with the count', () => {
  assert.equal(count(1234567), (1234567).toLocaleString());
  assert.equal(count(null), '—');
  assert.equal(count(undefined), '—');
  assert.equal(percent(.125), new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 }).format(.125));
  assert.equal(quantity(1, 'file'), '1 file');
  assert.equal(quantity(0, 'file'), '0 files');
  assert.equal(quantity(2000, 'file'), `${(2000).toLocaleString()} files`);
});

test('paths split into folder and name, and a folder holds only what is under it', () => {
  assert.equal(parentPath('src/app/main.ts'), 'src/app');
  assert.equal(parentPath('README.md'), '');
  assert.equal(basename('src/app/main.ts'), 'main.ts');
  assert.equal(basename('README.md'), 'README.md');
  assert.equal(inside('src/app/main.ts', ''), true);
  assert.equal(inside('src/app/main.ts', 'src'), true);
  assert.equal(inside('srcx/main.ts', 'src'), false);
});

test('a query holds where any of the strings contains it, and an empty one everywhere', () => {
  assert.equal(contains('', []), true);
  assert.equal(contains('lodash', ['Lodash', undefined]), true);
  assert.equal(contains('react', [undefined, 'vue']), false);
});

test('names sort as people read them, numbers by value', () => {
  assert.deepEqual(['file10', 'file9', 'File1'].sort(collator.compare), ['File1', 'file9', 'file10']);
});

test('stored choices are read and forgotten, and blocked storage falls back quietly', () => {
  store(() => localStorage, 'repometry.test', '42');
  assert.equal(stored(() => localStorage, 'repometry.test'), '42');
  store(() => localStorage, 'repometry.test', null);
  assert.equal(stored(() => localStorage, 'repometry.test'), null);
  const blocked = (): Storage => { throw new Error('SecurityError'); };
  assert.equal(stored(blocked, 'repometry.test'), null);
  assert.doesNotThrow(() => store(blocked, 'repometry.test', '1'));
});

test('an element of the page is found by its id', () => {
  loadShell();
  assert.equal(byId('project-name').textContent, 'Repository report');
});

test('a notice replaces a container content with one status line', () => {
  const container = element('div');
  container.append(element('table'), element('p'));
  notice(container, 'No packages match the filter.');
  assert.equal(container.children.length, 1);
  const line = container.firstElementChild!;
  assert.equal(line.className, 'detail empty');
  assert.equal(line.getAttribute('role'), 'status');
  assert.equal(line.textContent, 'No packages match the filter.');
});
