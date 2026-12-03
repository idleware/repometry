import { resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { createCommitPicker, pickerStatus } from '@repometry/report/internal/html/app/viewer-commit-picker.js';
import { dayTime } from '@repometry/report/internal/html/app/viewer-commits.js';
import type { PublicHistoryEntry } from '@repometry/report/internal/json/wire/public-history-model.js';

const entry = (sha: string, extra: Partial<PublicHistoryEntry> = {}): PublicHistoryEntry => ({
  sha: sha.padEnd(40, '0'), generatedAt: '2026-11-21T10:00:00.000Z', status: 'complete', files: 1, parsed: 1,
  lines: 1, functions: 1, maxComplexity: 1, lineCoverage: null, ...extra,
});

const history = [
  entry('a1b2c3d', { committedAt: '2026-11-20T09:00:00.000Z', subject: 'Fix badge colours', author: { name: 'Ada Lovelace', email: 'ada@example.org' },
    tags: ['v2.0.0', 'latest', 'stable', 'release'] }),
  entry('b4a1e5f', { committedAt: '2026-11-19T09:00:00.000Z', subject: 'Release notes', author: { name: 'Grace Hopper' } }),
  entry('c0ffee1', { committedAt: '2026-10-02T09:00:00.000Z', subject: 'Parse headers' }),
];

function mount(entries: readonly PublicHistoryEntry[] = history, branch?: string) {
  const slot = document.createElement('div');
  const outside = document.createElement('button');
  document.body.append(slot, outside);
  const picked: string[] = [];
  const picker = createCommitPicker(slot, entries, sha => picked.push(sha), branch);
  const input = slot.querySelector<HTMLInputElement>('input.commit-search')!;
  const popover = slot.querySelector<HTMLElement>('.commit-popover')!;
  const options = () => [...slot.querySelectorAll<HTMLElement>('.commit-option')];
  const active = () => options().findIndex(item => item.classList.contains('active'));
  const key = (name: string) => {
    const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
    input.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const type = (text: string) => {
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const status = () => slot.querySelector('.commit-status')!.textContent;
  return { slot, outside, picked, picker, input, popover, options, active, key, type, status };
}

beforeEach(() => resetDom());

test('the closed picker shows the selected commit, its branch and an accessible name', () => {
  const { slot, input, popover } = mount(history, 'main');
  assert.equal(popover.hidden, true);
  assert.equal(slot.querySelector('.commit-current .commit-hash')!.textContent, 'a1b2c3d');
  assert.equal(slot.querySelector('.commit-current-text')!.textContent, 'Fix badge colours');
  assert.equal(slot.querySelector('.commit-branch')!.textContent, 'main');
  assert.equal(slot.querySelector<HTMLElement>('.commit-branch')!.title, 'Branch main');
  assert.equal(input.getAttribute('aria-label'), 'Branch main, commit a1b2c3d: Fix badge colours. Type to search commits');
  assert.equal(input.placeholder, 'Message, tag, author, date or hash');
  assert.equal(input.getAttribute('aria-expanded'), 'false');
  assert.equal(slot.querySelector<HTMLElement>('.commit-field')!.title, `${history[0]!.sha}\nFix badge colours`);
});

test('a history without messages is searched by hash or date and lists commits by their date', () => {
  const bare = [entry('d00d123', { committedAt: '2026-11-01T12:00:00.000Z' }), entry('e00e456', { generatedAt: 'not a date' })];
  const { slot, input, options, status } = mount(bare);
  assert.equal(input.placeholder, 'Hash or date');
  assert.equal(input.getAttribute('aria-label'), 'Commit d00d123. Type to search commits');
  assert.equal(slot.querySelector('.commit-current-text')!.textContent, dayTime.format(new Date('2026-11-01T12:00:00.000Z')));
  input.dispatchEvent(new Event('focus'));
  assert.deepEqual(options().map(item => item.querySelector('.commit-subject')!.textContent),
    [dayTime.format(new Date('2026-11-01T12:00:00.000Z')), '']);
  // No author and no tags: no second line, and the date is not repeated under itself.
  assert.equal(slot.querySelectorAll('.commit-option-meta').length, 0);
  assert.equal(status(), '2 commits');
});

test('focusing the field opens the list with the selected commit active and the branch counted', () => {
  const { slot, input, popover, options, active, status } = mount(history, 'main');
  input.dispatchEvent(new Event('focus'));
  assert.equal(popover.hidden, false);
  assert.ok(slot.classList.contains('open'));
  assert.equal(input.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(options().map(item => item.querySelector('.commit-hash')!.textContent), ['a1b2c3d', 'b4a1e5f', 'c0ffee1']);
  assert.deepEqual(options().map(item => item.getAttribute('aria-selected')), ['true', 'false', 'false']);
  assert.equal(active(), 0);
  assert.equal(input.getAttribute('aria-activedescendant'), 'commit-option-0');
  assert.equal(status(), '3 commits on main');
});

test('an option names the author and date, shows two tags and folds the rest into a count', () => {
  const { slot, input } = mount();
  input.dispatchEvent(new Event('focus'));
  const first = slot.querySelector('.commit-option')!;
  assert.equal(first.querySelector('.commit-meta')!.textContent, `Ada Lovelace · ${dayTime.format(new Date('2026-11-20T09:00:00.000Z'))}`);
  assert.deepEqual([...first.querySelectorAll('.commit-tag')].map(tag => tag.textContent), ['v2.0.0', 'latest', '+2']);
  assert.equal(first.querySelector<HTMLElement>('.commit-tag-more')!.title, 'stable\nrelease');
});

test('typing narrows the list, marks the typed words and puts found tags first', () => {
  const { slot, type, options, status, active } = mount(history, 'main');
  type('release');
  assert.deepEqual(options().map(item => item.querySelector('.commit-hash')!.textContent), ['a1b2c3d', 'b4a1e5f']);
  assert.equal(active(), 0);
  assert.equal(status(), '2 commits');
  const tags = [...options()[0]!.querySelectorAll('.commit-tag')].map(tag => tag.textContent);
  assert.equal(tags[0], 'release');
  assert.equal(options()[1]!.querySelector('.commit-subject mark')!.textContent, 'Release');
  type('example');
  assert.equal(slot.querySelector('.commit-meta')!.textContent?.startsWith('Ada Lovelace <ada@example.org>'), true);
  type('a1b');
  assert.equal(options()[0]!.querySelector('.commit-hash mark')!.textContent, 'a1b');
});

test('a search that finds nothing says so and leaves no active option', () => {
  const { type, options, status, input } = mount();
  type('nothing-like-this');
  assert.equal(options().length, 0);
  assert.equal(status(), 'No commits match “nothing-like-this”');
  assert.equal(input.hasAttribute('aria-activedescendant'), false);
});

test('the status line counts what is listed out of a long history', () => {
  assert.equal(pickerStatus(120, 50, '', 'main'), '50 of 120 commits · type to narrow');
  assert.equal(pickerStatus(1200, 50, 'fix', undefined), `50 of ${(1200).toLocaleString()} matches · type to narrow`);
  assert.equal(pickerStatus(1, 1, '', undefined), '1 commit');
  assert.equal(pickerStatus(2, 2, 'fix', 'main'), '2 commits');
});

test('arrows wrap around the list and Enter picks the active commit', () => {
  const { picked, key, active, popover, input } = mount();
  assert.equal(key('ArrowDown'), true);
  assert.equal(popover.hidden, false);
  assert.equal(active(), 0);
  key('ArrowUp');
  assert.equal(active(), 2);
  key('ArrowDown');
  key('ArrowDown');
  assert.equal(active(), 1);
  assert.equal(input.getAttribute('aria-activedescendant'), 'commit-option-1');
  assert.equal(key('Enter'), true);
  assert.deepEqual(picked, [history[1]!.sha]);
  assert.equal(popover.hidden, true);
  assert.equal(input.getAttribute('aria-expanded'), 'false');
});

test('Enter on a closed list opens it, and picking the current commit calls nothing', () => {
  const { picked, key, popover } = mount();
  key('Enter');
  assert.equal(popover.hidden, false);
  key('Enter');
  assert.deepEqual(picked, []);
  assert.equal(popover.hidden, true);
});

test('page keys jump eight options and stop at either end', () => {
  const many = Array.from({ length: 12 }, (_, position) => entry(`f${String(position).padStart(6, '0')}`, { subject: `Commit ${position}` }));
  const { key, active, input } = mount(many);
  input.dispatchEvent(new Event('focus'));
  assert.equal(key('PageDown'), true);
  assert.equal(active(), 8);
  key('PageDown');
  assert.equal(active(), 11);
  key('PageUp');
  assert.equal(active(), 3);
  key('PageUp');
  assert.equal(active(), 0);
});

test('arrows and Enter on an empty result keep the list open and pick nothing', () => {
  const { key, type, picked, popover } = mount();
  type('zzz');
  assert.equal(key('ArrowDown'), true);
  assert.equal(key('Enter'), true);
  assert.deepEqual(picked, []);
  assert.equal(popover.hidden, false);
});

test('Escape closes the list and clears the search, other keys pass to the browser', () => {
  const { key, type, popover, input, slot } = mount();
  type('fix');
  assert.equal(key('a'), false);
  assert.equal(key('Escape'), true);
  assert.equal(popover.hidden, true);
  assert.equal(input.value, '');
  assert.equal(slot.classList.contains('open'), false);
  assert.equal(input.hasAttribute('aria-activedescendant'), false);
  assert.equal(key('Escape'), false);
});

test('a click on an option picks it, and hovering moves the highlight', () => {
  const { input, options, active, picked } = mount();
  input.dispatchEvent(new Event('focus'));
  options()[2]!.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
  assert.equal(active(), 2);
  options()[2]!.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
  assert.equal(active(), 2);
  const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
  options()[2]!.dispatchEvent(press);
  assert.equal(press.defaultPrevented, true);
  options()[2]!.click();
  assert.deepEqual(picked, [history[2]!.sha]);
});

test('a press outside the picker closes it, a press inside keeps it open', () => {
  const { slot, outside, input, popover } = mount();
  input.dispatchEvent(new Event('focus'));
  slot.querySelector('.commit-status')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  assert.equal(popover.hidden, false);
  outside.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  assert.equal(popover.hidden, true);
});

test('a press on the field opens the list, and leaving the field closes it', () => {
  const { slot, input, popover } = mount(history, 'main');
  const press = new Event('pointerdown', { bubbles: true, cancelable: true });
  slot.querySelector('.commit-branch')!.dispatchEvent(press);
  assert.equal(press.defaultPrevented, true);
  assert.equal(popover.hidden, false);
  input.dispatchEvent(new Event('blur'));
  assert.equal(popover.hidden, true);
});

test('typing into a closed field opens it on the matches', () => {
  const { type, popover, options } = mount();
  type('parse');
  assert.equal(popover.hidden, false);
  assert.equal(options().length, 1);
});

test('setting the commit from outside relabels the field, unknown commits are ignored, and hiding closes it', () => {
  const { slot, picker, input, popover } = mount();
  picker.set(history[1]!.sha);
  assert.equal(slot.querySelector('.commit-current .commit-hash')!.textContent, 'b4a1e5f');
  picker.set('ffffff');
  assert.equal(slot.querySelector('.commit-current .commit-hash')!.textContent, 'b4a1e5f');
  input.dispatchEvent(new Event('focus'));
  assert.equal(slot.querySelector('.commit-option.active .commit-hash')!.textContent, 'b4a1e5f');
  assert.equal(picker.hidden, false);
  picker.hidden = true;
  assert.equal(picker.hidden, true);
  assert.equal(slot.hidden, true);
  assert.equal(popover.hidden, true);
  picker.hidden = false;
  assert.equal(slot.hidden, false);
});
