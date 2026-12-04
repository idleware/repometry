import { resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changeSchema } from '@repometry/report/internal/json/wire/change-model.js';
import type { ViewerChange } from '@repometry/report/internal/json/wire/change-model.js';
import { changeView } from '@repometry/report/internal/html/app/viewer-changes.js';
import { useSources } from '@repometry/report/internal/html/app/viewer-source.js';

const path = 'src/change.ts';
const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const finding = { tool: 'repometry', rule: 'complexity', level: 'medium', category: 'structure', message: 'Example function is too complex',
  path, line: 2, value: 17 } as const;
const result: ViewerChange = { schema: changeSchema, reason: 'Review failed: 2 new or worsened issues on the changed lines, 0 allowed.',
  review: { schema: 'urn:repometry:schema:pull-review:2', number: null, generatedAt: '2026-01-01T00:00:00.000Z', base: 'main',
    mergeBase: base, head, changedFiles: 1, verdict: 'failed', notes: [], unmeasured: [], debt: { added: 5, removed: 0 },
    issues: [{ effect: 'new', finding: { ...finding, value: 18 }, before: null, fixed: false, debtMinutes: 5, context: [] },
      { effect: 'worsened', finding, before: 12, fixed: false, debtMinutes: 0, context: [] },
      { effect: 'touched', finding, before: 17, fixed: false, debtMinutes: 0, context: [] }],
    issueGate: { maximum: 0, count: 2, status: 'failed' },
    coverage: { imported: true, covered: 1, total: 2, percent: 50, uncovered: [], unmapped: [], gate: null } },
  findings: { maintainability: [{ effect: 'new', total: 1, levels: ['medium'] }, { effect: 'worsened', total: 1, levels: ['medium'] }],
    security: [], legal: [], debt: { added: 5, removed: 0 } },
  files: [{ path, previous: path, added: [{ first: 2, last: 2 }], removed: [{ first: 2, last: 2 }], whole: false,
    coverage: { covered: 1, total: 2 } }],
};

test('the review identifies the verdict and links the affected file and lines', async t => {
  resetDom('http://localhost/');
  useSources({ provider: 'local', url: './sources/{revision}/{path}' });
  const load = t.mock.method(globalThis, 'fetch', async () => new Response('one\ntwo\nthree\n'));
  const scroll = t.mock.method(window, 'scrollTo', (_options: ScrollToOptions) => undefined);
  t.mock.getter(window, 'scrollY', () => 240);
  const page = changeView(result);
  document.body.append(page);
  assert.equal(page.querySelector('.change-verdict')?.textContent, 'Failed');
  assert.match(page.textContent ?? '', /1 worsened/);
  assert.match(page.textContent ?? '', /12 → 17/);
  assert.doesNotMatch(page.textContent ?? '', /— → 18/);
  assert.equal(page.querySelector('.change-severity')?.textContent, 'medium');
  assert.match(page.textContent ?? '', /1 of 2 changed lines covered/);
  const groups = [...page.querySelectorAll<HTMLDetailsElement>('.change-issue-group')];
  assert.deepEqual(groups.map(group => group.open), [true, true, false]);
  location.hash = groups[0]!.querySelector('a')!.hash;
  window.dispatchEvent(new Event('hashchange'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(load.mock.calls[0]?.arguments[0], `./sources/${head}/${path}`);
  assert.deepEqual([...page.querySelectorAll('.src-changed')].map(line => line.id), ['L2']);
  assert.deepEqual(scroll.mock.calls[0]?.arguments[0], { top: 0 });
  location.hash = '#changes';
  window.dispatchEvent(new Event('hashchange'));
  assert.deepEqual(scroll.mock.calls.at(-1)?.arguments[0], { top: 240 });
});


test('the review omits per-file coverage without an import and names empty dependency changes once', () => {
  resetDom('http://localhost/');
  const page = changeView({ ...result, review: { ...result.review,
    coverage: { ...result.review.coverage, imported: false }, digest: { categories: { dependencies: true },
      dependencies: { added: 0, removed: 0, updated: 0 } } }, files: result.files.map(file => ({ ...file, coverage: null })) });
  assert.match(page.textContent ?? '', /Coverage not imported/);
  assert.match(page.textContent ?? '', /No changes/);
  assert.doesNotMatch(page.textContent ?? '', /Coverage unavailable|0 added/);
});
