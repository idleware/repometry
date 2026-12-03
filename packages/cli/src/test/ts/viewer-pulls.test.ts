import { resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PullReview } from '@repometry/report/internal/json/wire/pull-review-model.js';
import { renderPulls } from '@repometry/report/internal/html/app/viewer-pulls.js';

const base = 'b'.repeat(40);
const head = 'c'.repeat(40);

type Review = { -readonly [K in keyof PullReview]: PullReview[K] };

function review(overrides: Partial<Review> = {}): PullReview {
  return {
    schema: 'urn:repometry:schema:pull-review:1',
    number: 42,
    generatedAt: '2026-01-02T03:04:05.000Z',
    base,
    mergeBase: base,
    head,
    coverage: {
      base: { status: 'complete', value: 80 },
      head: { status: 'complete', value: 82.5 },
      delta: 2.5,
      reason: null,
      gate: { status: 'passed', maxDrop: 1 },
    },
    diff: {
      status: 'complete', covered: 3, total: 4, percent: 75,
      files: [
        { path: 'src/a.ts', addedLines: 2, covered: 2, total: 2 },
        { path: 'src/deep/b.ts', addedLines: 5, covered: 1, total: 2 },
      ],
      gaps: [],
      excludedPaths: null,
      coverageInputDigest: null,
      uncovered: [{ path: 'src/deep/b.ts', lines: [7] }],
      gate: { status: 'failed', minimumPercent: 80, minimumLines: 1 },
    },
    findings: {
      added: [
        { tool: 'repometry', rule: 'complexity', category: 'structure', level: 'high', message: 'Too complex', path: 'src/a.ts', line: 3 },
        { tool: 'eslint', rule: 'no-var', category: 'lint', level: 'low', message: 'Use let', path: 'src/c.ts' },
        { tool: 'gitleaks', rule: 'key', category: 'secret', level: 'critical', message: 'A key' },
      ],
      qualityCount: 3,
      reason: null,
      gate: { status: 'indeterminate', maximum: 0 },
    },
    ...overrides,
  };
}

function render(records: readonly PullReview[]): HTMLElement {
  resetDom();
  const container = document.createElement('div');
  document.body.append(container);
  renderPulls(container, records);
  return container;
}

function facts(container: HTMLElement): string[][] {
  return [...container.querySelectorAll('.pull-fact')].map(fact =>
    [...fact.children].map(child => child.textContent ?? ''));
}

function rows(container: HTMLElement, label: string): string[][] {
  const table = container.querySelector(`table[aria-label="${label}"]`);
  assert.ok(table, `the ${label} table is drawn`);
  return [...table.querySelectorAll('tbody tr')].map(row => [...row.children].map(cell => cell.textContent ?? ''));
}

test('the Pull requests page says how to save a review when there are none', () => {
  const container = render([]);
  assert.equal(container.querySelector('h2')?.textContent, 'Pull requests');
  assert.match(container.querySelector('.empty')?.textContent ?? '', /^No saved PR reviews\./);
  assert.equal(container.querySelector('select'), null);
});

test('a single review shows its number, revisions and three summary figures with their gates', () => {
  const container = render([review()]);
  assert.equal(container.querySelector('h2')?.textContent, 'Pull requests #42');
  assert.deepEqual([...container.querySelectorAll('.pull-revisions code')].map(code => code.textContent), ['bbbbbbb', 'ccccccc']);
  assert.deepEqual(facts(container), [
    ['Total coverage', '82.5%', '+2.5 pp from base', 'Gate passed'],
    ['Changed-line coverage', '75%', '3 of 4 measured lines', 'Gate failed'],
    ['New issues', '3', 'Compared with base', 'Gate pending data'],
  ]);
  assert.deepEqual([...container.querySelectorAll<HTMLElement>('.pull-gate')].map(badge => badge.dataset.status),
    ['complete', 'failed', 'partial']);
  assert.equal(container.querySelector('select'), null, 'one review needs no picker');
});

test('changed files list the most missed lines first, with their missed ranges', () => {
  const container = render([review({
    diff: {
      ...review().diff,
      files: [
        { path: 'src/a.ts', addedLines: 2, covered: 2, total: 2 },
        { path: 'src/deep/b.ts', addedLines: 9, covered: 1, total: 6 },
        { path: 'src/c.ts', addedLines: 4, covered: null, total: null },
        { path: 'src/d.ts', addedLines: 8, covered: 2, total: 2 },
      ],
      uncovered: [{ path: 'src/deep/b.ts', lines: [3, 4, 5, 9, 11, 12] }],
      gaps: [{ path: 'src/c.ts', reason: 'No LCOV record' }, { path: 'gen/x.ts', reason: 'Generated' }],
      excludedPaths: ['dist/**', 'vendor/**'],
    },
  })]);
  const section = container.querySelectorAll('.pull-section')[0]!;
  assert.equal(section.querySelector('h3')?.textContent, 'Changed files');
  assert.equal(section.querySelector('.pull-exclusions')?.textContent, 'Path exclusions · dist/**, vendor/**');
  const table = rows(container, 'Changed file coverage');
  assert.deepEqual(table.map(row => row.slice(1)), [['9', '1 / 6'], ['8', '2 / 2'], ['2', '2 / 2'], ['4', '—']]);
  const missed = section.querySelector('details.pull-missed-lines')!;
  assert.equal(missed.querySelector('summary')?.textContent, '6 missed lines');
  assert.equal(missed.querySelector('span')?.textContent, '3–5, 9, 11–12');
  assert.equal(section.querySelectorAll('th[scope="row"] wbr').length, 2 + 1 + 1 + 1, 'each path breaks at its slashes');
  assert.equal(section.querySelectorAll('tbody tr')[3]!.querySelector('th p')?.textContent, 'No LCOV record');
  assert.equal(section.querySelector('h4')?.textContent, 'Coverage gaps');
  assert.deepEqual([...section.querySelectorAll('.pull-gaps li')].map(item => item.textContent), ['gen/x.ts · Generated']);
});

test('a file with one missed line says line, not lines', () => {
  const container = render([review()]);
  assert.equal(container.querySelector('details.pull-missed-lines summary')?.textContent, '1 missed line');
  assert.equal(container.querySelector('details.pull-missed-lines span')?.textContent, '7');
});

test('a review with only coverage gaps shows the gaps without a table', () => {
  const container = render([review({
    diff: { ...review().diff, files: [], uncovered: [], gaps: [{ path: 'src/x.ts', reason: 'Not instrumented' }] },
  })]);
  assert.equal(container.querySelector('table[aria-label="Changed file coverage"]'), null);
  assert.deepEqual([...container.querySelectorAll('.pull-gaps li')].map(item => item.textContent), ['src/x.ts · Not instrumented']);
});

test('a review without changed files explains why', () => {
  const unavailable = render([review({
    diff: { ...review().diff, status: 'unavailable', files: [], uncovered: [], percent: null, gate: null },
  })]);
  const section = unavailable.querySelectorAll('.pull-section')[0]!;
  assert.equal(section.querySelector('p.detail')?.textContent, 'Provide LCOV for this head revision to inspect its changed lines.');
  assert.deepEqual(facts(unavailable)[1], ['Changed-line coverage', 'Unavailable', 'Coverage unavailable']);
  const none = render([review({
    diff: { ...review().diff, status: 'not-applicable', files: [], uncovered: [], percent: null, gate: null },
  })]);
  assert.equal(none.querySelectorAll('.pull-section')[0]!.querySelector('p.detail')?.textContent,
    'No added or modified source lines in the inspected scope.');
  assert.deepEqual(facts(none)[1], ['Changed-line coverage', 'Unavailable', 'No measured changed lines']);
});

test('partial changed-line coverage is marked as partial', () => {
  const container = render([review({ diff: { ...review().diff, status: 'partial', gate: null } })]);
  assert.deepEqual(facts(container)[1], ['Changed-line coverage', '75%', '3 of 4 measured lines · Partial']);
});

test('new issues list each finding with its tool, rule, place and severity', () => {
  const container = render([review()]);
  const section = container.querySelectorAll('.pull-section')[1]!;
  assert.equal(section.querySelector('h3')?.textContent, 'New issues');
  assert.deepEqual(rows(container, 'Newly introduced findings'), [
    ['Too complexrepometry · complexity', 'src/a.ts:3', 'high'],
    ['Use leteslint · no-var', 'src/c.ts', 'low'],
    ['A keygitleaks · key', '—', 'critical'],
  ]);
  assert.deepEqual([...section.querySelectorAll('thead th')].map(th => th.textContent), ['Finding', 'Source', 'Severity']);
});

test('a review without new issues says so, or why it could not compare', () => {
  const clean = render([review({ findings: { added: [], qualityCount: 0, reason: null, gate: null } })]);
  assert.equal(clean.querySelectorAll('.pull-section')[1]!.querySelector('p')?.textContent, 'No new issues in the inspected scope.');
  assert.deepEqual(facts(clean)[2], ['New issues', '0', 'Compared with base']);
  const unknown = render([review({ findings: { added: null, qualityCount: null, reason: 'analysis-changed', gate: null } })]);
  assert.equal(unknown.querySelectorAll('.pull-section')[1]!.querySelector('p')?.textContent,
    'The base and head used different analysis settings.');
  assert.deepEqual(facts(unknown)[2], ['New issues', 'Unavailable']);
});

test('the issue figure notes when the gate counted a different number of quality issues', () => {
  const container = render([review({
    findings: { ...review().findings, qualityCount: 2, gate: { status: 'not-applicable', maximum: 5 } },
  })]);
  assert.deepEqual(facts(container)[2], ['New issues', '3', 'Gate counted 2 quality issues', 'Gate skipped']);
  assert.equal(container.querySelectorAll<HTMLElement>('.pull-gate')[2]!.dataset.status, 'not-applicable');
});

test('total coverage without a head or a comparable base explains what is missing', () => {
  const container = render([review({
    coverage: { base: { status: 'complete', value: 80 }, head: null, delta: null, reason: 'method-changed', gate: null },
  })]);
  assert.deepEqual(facts(container)[0], ['Total coverage', 'Unavailable', 'No comparable base coverage']);
  assert.equal(container.querySelector('.pull-summary-block > p.detail')?.textContent, 'The base and head used different coverage methods.');
  const unmeasured = render([review({
    coverage: { base: null, head: null, delta: null, reason: 'reports-unavailable', gate: null },
  })]);
  assert.equal(unmeasured.querySelector('.pull-summary-block > p.detail'), null, 'nothing was measured, so no reason is shown');
});

test('a review without a number shows no number in the heading', () => {
  const container = render([review({ number: null })]);
  assert.equal(container.querySelector('h2')?.textContent, 'Pull requests');
});

test('several reviews get a picker that switches the shown review', () => {
  const second = review({ number: 7, head: 'd'.repeat(40), findings: { added: [], qualityCount: 0, reason: null, gate: null } });
  const container = render([review(), second]);
  assert.equal(container.querySelector('h2')?.textContent, 'Pull requests');
  const select = container.querySelector('select')!;
  assert.equal(container.querySelector('.pull-picker')?.firstChild?.textContent, 'Saved review');
  assert.deepEqual([...select.options].map(option => option.textContent), ['#42 · ccccccc', '#7 · ddddddd']);
  assert.equal(container.querySelectorAll('.pull-revisions code')[1]!.textContent, 'ccccccc');
  select.selectedIndex = 1;
  select.dispatchEvent(new Event('change'));
  assert.equal(container.querySelectorAll('.pull-revisions code')[1]!.textContent, 'ddddddd');
  assert.equal(container.querySelectorAll('.pull-section')[1]!.querySelector('p')?.textContent, 'No new issues in the inspected scope.');
});
