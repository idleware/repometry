import { resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { choice, choices, chosenLabel, dismissible, multiChoice, navigationButtons, pager, pressSegment, searchField, segmented }
  from '@repometry/report/internal/html/app/viewer-controls.js';
import { element } from '@repometry/report/internal/html/app/viewer-dom.js';

beforeEach(() => resetDom());

const pressed = (group: HTMLElement) => [...group.querySelectorAll('button')].map(button => button.getAttribute('aria-pressed'));

test('a search field is a labelled search input without spellcheck', () => {
  const { label, input } = searchField('Package', 'Name or licence');
  assert.equal(label.querySelector('.fx-field-text')!.textContent, 'Package');
  assert.equal(label.contains(input), true);
  assert.equal(input.type, 'search');
  assert.equal(input.placeholder, 'Name or licence');
  assert.equal(input.spellcheck, false);
});

test('a segmented switch presses the clicked segment and reports its value', () => {
  const changes: string[] = [];
  const group = segmented('Show', [['all', 'All'], ['direct', 'Direct'], ['flagged', 'Flagged']], 'direct', value => changes.push(value));
  assert.equal(group.getAttribute('role'), 'group');
  assert.equal(group.getAttribute('aria-label'), 'Show');
  assert.deepEqual([...group.querySelectorAll('button')].map(button => button.textContent), ['All', 'Direct', 'Flagged']);
  assert.deepEqual(pressed(group), ['false', 'true', 'false']);
  group.querySelectorAll('button')[2]!.click();
  assert.deepEqual(pressed(group), ['false', 'false', 'true']);
  assert.deepEqual(changes, ['flagged']);
  pressSegment(group, 'All');
  assert.deepEqual(pressed(group), ['true', 'false', 'false']);
  assert.deepEqual(changes, ['flagged']);
});

test('a dismissible menu closes on a press elsewhere or on Escape, and returns focus to its summary', () => {
  const menu = element('details');
  const summary = element('summary', '', 'Columns');
  const inside = element('button', '', 'Inside');
  menu.append(summary, inside);
  const outside = element('button', '', 'Outside');
  document.body.append(menu, outside);
  dismissible(menu);
  const open = () => {
    menu.open = true;
    menu.dispatchEvent(new Event('toggle'));
  };
  open();
  inside.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  assert.equal(menu.open, true);
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
  assert.equal(menu.open, true);
  outside.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  assert.equal(menu.open, false);
  menu.dispatchEvent(new Event('toggle'));
  open();
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  assert.equal(menu.open, false);
  assert.equal(document.activeElement, summary);
});

test('a multiple choice button says all, up to two names, or a count', () => {
  assert.equal(chosenLabel([], 'All licences', 'licences'), 'All licences');
  assert.equal(chosenLabel(['MIT', 'ISC'], 'All licences', 'licences'), 'MIT, ISC');
  assert.equal(chosenLabel(['MIT', 'ISC', 'BSD'], 'All licences', 'licences'), '3 licences');
});

test('a multiple choice lists options with counts and headings, and keeps only offered initial values', () => {
  const heading = element('p', 'fx-multi-heading', 'Permissive');
  const { element: menu, values } = multiChoice({ text: 'Licence', all: 'All licences', plural: 'licences' },
    [heading, ['mit', 'MIT', 1200], ['isc', 'ISC', 3]], () => {}, ['isc', 'gpl']);
  assert.equal(menu.hidden, false);
  assert.deepEqual([...values], ['isc']);
  const summary = menu.querySelector('summary')!;
  assert.equal(summary.textContent, 'ISC');
  assert.equal(summary.title, 'ISC');
  assert.equal(summary.getAttribute('aria-label'), 'Licence: ISC');
  assert.ok(menu.classList.contains('fx-multi-active'));
  assert.equal(menu.querySelector('.fx-column-toggles')!.firstElementChild, heading);
  assert.deepEqual([...menu.querySelectorAll('.fx-multi-name')].map(node => node.textContent), ['MIT', 'ISC']);
  assert.deepEqual([...menu.querySelectorAll('.fx-multi-count')].map(node => node.textContent), [(1200).toLocaleString(), '3']);
  assert.deepEqual([...menu.querySelectorAll<HTMLInputElement>('input[type=checkbox]')].map(box => box.checked), [false, true]);
});

test('ticking and unticking options updates the chosen values and the button', () => {
  let changes = 0;
  const { element: menu, values } = multiChoice({ text: 'Licence', all: 'All licences', plural: 'licences' },
    [['mit', 'MIT', 2], ['isc', 'ISC', 3]], () => changes++);
  const summary = menu.querySelector('summary')!;
  assert.equal(summary.textContent, 'All licences');
  assert.equal(summary.getAttribute('aria-label'), 'Licence: All licences');
  assert.equal(menu.classList.contains('fx-multi-active'), false);
  const [mit, isc] = [...menu.querySelectorAll<HTMLInputElement>('input[type=checkbox]')];
  mit!.checked = true;
  mit!.dispatchEvent(new Event('change'));
  isc!.checked = true;
  isc!.dispatchEvent(new Event('change'));
  assert.deepEqual([...values].sort(), ['isc', 'mit']);
  assert.equal(summary.textContent, 'MIT, ISC');
  assert.equal(changes, 2);
  mit!.checked = false;
  mit!.dispatchEvent(new Event('change'));
  assert.deepEqual([...values], ['isc']);
  assert.equal(summary.textContent, 'ISC');
});

test('a multiple choice with its own wording names the ticked values its way', () => {
  const { element: menu } = multiChoice({ text: 'Severity', all: 'Any severity', plural: 'severities', label: chosen => `${chosen.join('+')} only` },
    [['high', 'High', 1], ['low', 'Low', 4]], () => {}, ['high']);
  assert.equal(menu.querySelector('summary')!.textContent, 'high only');
});

test('a multiple choice with one option or none hides itself', () => {
  assert.equal(multiChoice({ text: 'Licence', all: 'All', plural: 'licences' }, [['mit', 'MIT', 2]], () => {}).element.hidden, true);
  assert.equal(multiChoice({ text: 'Licence', all: 'All', plural: 'licences' }, [], () => {}).element.hidden, true);
});

test('a choice is a labelled select with the given option selected', () => {
  const { label, select } = choice('Group by', [['', 'Nothing'], ['lang', 'Language']], 'lang');
  assert.equal(label.querySelector('.fx-field-text')!.textContent, 'Group by');
  assert.deepEqual([...select.options].map(option => [option.value, option.textContent]), [['', 'Nothing'], ['lang', 'Language']]);
  assert.equal(select.value, 'lang');
});

test('choices put the catch-all first, then each distinct value by its label in reading order', () => {
  assert.deepEqual(choices('All', ['file10', 'file9', 'beta', 'file9']), [['', 'All'], ['beta', 'beta'], ['file9', 'file9'], ['file10', 'file10']]);
  assert.deepEqual(choices<'high' | 'low'>('Any', ['low', 'high'], { low: 'Minor' }), [['', 'Any'], ['high', 'high'], ['low', 'Minor']]);
});

test('page buttons say where the reader is and disable at either end', () => {
  const moves: string[] = [];
  const { section, update } = navigationButtons('Pages of packages', () => moves.push('back'), () => moves.push('next'));
  assert.equal(section.getAttribute('aria-label'), 'Pages of packages');
  const [back, forward] = [...section.querySelectorAll('button')];
  update(0, 3);
  assert.equal(section.querySelector('.fx-note')!.textContent, '1 of 3');
  assert.equal(back!.disabled, true);
  assert.equal(forward!.disabled, false);
  update(2, 3);
  assert.equal(back!.disabled, false);
  assert.equal(forward!.disabled, true);
  forward!.click();
  back!.click();
  assert.deepEqual(moves, ['back']);
  update(1, 3);
  forward!.click();
  assert.deepEqual(moves, ['back', 'next']);
});

test('a pager moves its page and renders again on each move', () => {
  let renders = 0;
  const state = pager('Pages', () => {
    renders++;
    state.update(state.page, 4);
  });
  state.update(0, 4);
  const [back, forward] = [...state.section.querySelectorAll('button')];
  forward!.click();
  forward!.click();
  assert.equal(state.page, 2);
  assert.equal(state.section.querySelector('.fx-note')!.textContent, '3 of 4');
  back!.click();
  assert.equal(state.page, 1);
  assert.equal(renders, 3);
});
