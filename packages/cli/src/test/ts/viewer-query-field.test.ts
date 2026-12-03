import { resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { queryField } from '@repometry/report/internal/html/app/viewer-query-field.js';
import type { Clause } from '@repometry/report/internal/html/app/viewer-filter.js';
import type { Suggestion } from '@repometry/report/internal/html/app/viewer-suggest.js';

const offered: readonly Suggestion[] = [
  { group: 'Languages', label: 'TypeScript', detail: '12 files', color: '#3178c6', clause: { kind: 'lang', value: 'TypeScript' } },
  { group: 'Languages', label: 'Go', detail: '3 files', clause: { kind: 'lang', value: 'Go' } },
  { group: 'Components', label: 'cli', clause: { kind: 'component', value: 'cli' } },
];

function mount(clauses: readonly Clause[] = [], suggestions: readonly Suggestion[] = offered) {
  const changes: { clauses: Clause[]; text: string }[] = [];
  const field = queryField(clauses, {
    suggestions: text => suggestions.filter(item => item.label.toLowerCase().includes(text.trim().toLowerCase())),
    change: (next, text) => changes.push({ clauses: [...next], text }),
  });
  const outside = document.createElement('button');
  document.body.append(field.element, outside);
  const root = field.element;
  const input = root.querySelector<HTMLInputElement>('input.qf-input')!;
  const popover = root.querySelector<HTMLElement>('.qf-popover')!;
  const labels = () => [...root.querySelectorAll('.qf-option-label')].map(node => node.textContent);
  const active = () => root.querySelector('.qf-option.active .qf-option-label')?.textContent ?? null;
  const chips = () => [...root.querySelectorAll('.qf-chip')].map(node =>
    `${node.querySelector('.qf-chip-key')!.textContent} ${node.querySelector('.qf-chip-value')!.textContent}`);
  const key = (name: string) => {
    const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
    input.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const type = (text: string) => {
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const focus = () => input.dispatchEvent(new Event('focus'));
  return { field, root, input, popover, labels, active, chips, key, type, focus, changes, outside };
}

beforeEach(() => resetDom());

test('an empty field invites a filter and is a closed combobox', () => {
  const { input, popover, chips } = mount();
  assert.deepEqual(chips(), []);
  assert.equal(input.placeholder, 'Filter by language, component, condition or path');
  assert.equal(input.getAttribute('aria-label'), 'Filter files');
  assert.equal(input.getAttribute('aria-expanded'), 'false');
  assert.equal(popover.hidden, true);
  assert.equal(input.getAttribute('aria-controls'), popover.querySelector('ul')!.id);
});

test('the chosen clauses show as chips that say what they select', () => {
  const { root, chips, input } = mount([{ kind: 'lang', value: 'Go' }, { kind: 'measure', measure: 'coverage', operator: '<', value: .8 },
    { kind: 'path', value: 'src/app' }]);
  assert.deepEqual(chips(), ['Language Go', 'Line coverage < 80%', 'Path src/app']);
  assert.equal(input.placeholder, 'Add a filter');
  assert.equal(root.querySelectorAll('.qf-chip-lang .qf-dot').length, 1);
  assert.equal(root.querySelector('.qf-chip-measure .qf-remove')!.getAttribute('aria-label'), 'Remove Line coverage < 80%');
});

test('removing a chip reports the narrower query', () => {
  const { root, chips, changes } = mount([{ kind: 'lang', value: 'Go' }, { kind: 'component', value: 'cli' }]);
  root.querySelector<HTMLButtonElement>('.qf-chip-lang .qf-remove')!.click();
  assert.deepEqual(chips(), ['Component cli']);
  assert.deepEqual(changes.at(-1), { clauses: [{ kind: 'component', value: 'cli' }], text: '' });
});

test('focusing opens the suggestions grouped under headings, with colour, detail and the first one active', () => {
  const { root, focus, popover, labels, active, input } = mount();
  focus();
  assert.equal(popover.hidden, false);
  assert.ok(root.classList.contains('open'));
  assert.equal(input.getAttribute('aria-expanded'), 'true');
  assert.deepEqual([...root.querySelectorAll('.qf-group')].map(node => node.textContent), ['Languages', 'Components']);
  assert.deepEqual(labels(), ['TypeScript', 'Go', 'cli']);
  assert.deepEqual([...root.querySelectorAll('.qf-option-detail')].map(node => node.textContent), ['12 files', '3 files']);
  assert.equal(root.querySelectorAll('.qf-option .qf-dot').length, 1);
  assert.equal(active(), 'TypeScript');
  assert.equal(input.getAttribute('aria-activedescendant'), root.querySelector('.qf-option')!.id);
  assert.match(root.querySelector('.qf-help')!.textContent!, /complexity>10/);
});

test('typing filters the suggestions and reports the text', () => {
  const { type, labels, changes } = mount();
  type('go ');
  assert.deepEqual(labels(), ['Go']);
  assert.deepEqual(changes.at(-1), { clauses: [], text: 'go' });
});

test('arrows move the highlight and wrap, and Enter makes the highlighted suggestion a chip', () => {
  const { key, active, chips, changes, input, labels } = mount();
  assert.equal(key('ArrowDown'), true);
  assert.equal(active(), 'Go');
  key('ArrowUp');
  key('ArrowUp');
  assert.equal(active(), 'cli');
  key('ArrowDown');
  assert.equal(active(), 'TypeScript');
  assert.equal(key('Enter'), true);
  assert.deepEqual(chips(), ['Language TypeScript']);
  assert.equal(input.value, '');
  assert.deepEqual(changes.at(-1), { clauses: [{ kind: 'lang', value: 'TypeScript' }], text: '' });
  // The open list is rendered again after the change.
  assert.deepEqual(labels(), ['TypeScript', 'Go', 'cli']);
});

test('the same suggestion chosen twice makes one chip', () => {
  const { root, focus, chips } = mount([{ kind: 'lang', value: 'Go' }]);
  focus();
  const go = [...root.querySelectorAll<HTMLElement>('.qf-option')].find(item => item.textContent?.startsWith('Go'))!;
  const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
  go.dispatchEvent(press);
  assert.equal(press.defaultPrevented, true);
  go.click();
  assert.deepEqual(chips(), ['Language Go']);
});

test('hovering a suggestion highlights it', () => {
  const { root, focus, active } = mount();
  focus();
  const options = root.querySelectorAll<HTMLElement>('.qf-option');
  options[2]!.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
  assert.equal(active(), 'cli');
  options[2]!.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
  assert.equal(active(), 'cli');
});

test('Enter with no suggestion makes a chip of the typed condition or path', () => {
  const { type, key, chips, popover } = mount([], []);
  type('complexity>10');
  key('Enter');
  assert.deepEqual(chips(), ['Peak cyclomatic > 10']);
  type('src/main');
  key('Escape');
  assert.equal(popover.hidden, true);
  key('Enter');
  assert.deepEqual(chips(), ['Peak cyclomatic > 10', 'Path src/main']);
  // Nothing typed and nothing offered: Enter adds nothing.
  key('Enter');
  assert.equal(chips().length, 2);
});

test('a typed word no measure knows still becomes a path chip', () => {
  const { type, key, chips } = mount([], []);
  type('unknown>3');
  key('Enter');
  assert.deepEqual(chips(), ['Path unknown>3']);
});

test('arrows with nothing to offer keep the list open with nothing active', () => {
  const { key, popover, input } = mount([], []);
  key('ArrowDown');
  assert.equal(popover.hidden, false);
  assert.equal(input.hasAttribute('aria-activedescendant'), false);
});

test('Escape closes an open list and passes through a closed one', () => {
  const { focus, key, popover, root, input } = mount();
  focus();
  assert.equal(key('Escape'), true);
  assert.equal(popover.hidden, true);
  assert.equal(root.classList.contains('open'), false);
  assert.equal(input.getAttribute('aria-expanded'), 'false');
  assert.equal(key('Escape'), false);
  assert.equal(key('Tab'), false);
});

test('Backspace in an empty field takes the last chip back into the text for editing', () => {
  const { key, chips, input, changes, type } = mount([{ kind: 'lang', value: 'Go' }, { kind: 'measure', measure: 'complexity', operator: '>', value: 10 }]);
  assert.equal(key('Backspace'), true);
  assert.deepEqual(chips(), ['Language Go']);
  assert.equal(input.value, 'complexity>10');
  assert.deepEqual(changes.at(-1), { clauses: [{ kind: 'lang', value: 'Go' }], text: 'complexity>10' });
  assert.equal(key('Backspace'), false);
  type('');
  key('Backspace');
  key('Backspace');
  assert.deepEqual(chips(), []);
  assert.equal(key('Backspace'), false);
});

test('a press outside closes the list; a press on the empty box focuses the input', () => {
  const { root, focus, popover, outside, input } = mount();
  focus();
  root.querySelector('.qf-help')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  assert.equal(popover.hidden, false);
  outside.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  assert.equal(popover.hidden, true);
  const box = root.querySelector<HTMLElement>('.qf-box')!;
  const press = new Event('pointerdown', { bubbles: true, cancelable: true });
  box.dispatchEvent(press);
  assert.equal(press.defaultPrevented, true);
  assert.equal(document.activeElement, input);
  const onInput = new Event('pointerdown', { bubbles: true, cancelable: true });
  input.dispatchEvent(onInput);
  assert.equal(onInput.defaultPrevented, false);
});

test('setting clauses from outside replaces the chips and reports them with the typed text', () => {
  const { field, chips, changes, type } = mount([{ kind: 'lang', value: 'Go' }]);
  type(' src ');
  assert.equal(field.text(), 'src');
  field.set([{ kind: 'has', value: 'findings' }, { kind: 'lockfile', value: 'yes' }]);
  assert.deepEqual(chips(), ['Has findings', 'Lockfile Yes']);
  assert.deepEqual(changes.at(-1), { clauses: [{ kind: 'has', value: 'findings' }, { kind: 'lockfile', value: 'yes' }], text: 'src' });
});
