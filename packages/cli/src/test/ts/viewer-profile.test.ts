import { resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { QualitySummary } from '@repometry/report/internal/json/wire/domain-types.js';
import type { InspectionContext } from '@repometry/report/internal/json/wire/inspection-context-model.js';
import type { InspectionDetails, ProfileSettings } from '@repometry/report/internal/json/wire/inspection-details-model.js';
import type { PublicHistoryEntry } from '@repometry/report/internal/json/wire/public-history-model.js';
import { renderProfile } from '@repometry/report/internal/html/app/viewer-profile.js';
import type { ProfileData } from '@repometry/report/internal/html/app/viewer-profile.js';
import type { Latest } from '@repometry/report/internal/html/app/viewer-profile-badges.js';

const report: PublicHistoryEntry = { sha: 'e'.repeat(40), generatedAt: '2026-11-01T00:00:00Z', status: 'complete', files: 10, parsed: 10,
  lines: 1000, functions: 40, maxComplexity: 12, lineCoverage: { covered: 85, total: 100 } };

const profile: ProfileSettings = {
  id: 'default',
  languages: [
    { plugin: 'ts', id: 'typescript', label: 'TypeScript', extensions: ['.ts', '.tsx'], globs: ['**/*.mts'] },
    { plugin: 'go', id: 'go', label: 'Go', extensions: ['.go'], globs: [], unavailableReason: 'go not found on PATH' },
  ],
  excludedPaths: ['dist/**'],
  excludedDirectories: ['node_modules'],
  rules: [
    { plugin: 'core', rule: 'nested-control-flow', limit: 4, minutesPerExcess: 10 },
    { plugin: 'eslint', rule: 'custom-rule', limit: 1, minutesPerExcess: 90 },
    { plugin: 'core', rule: 'function-complexity', limit: 15, minutesPerExcess: 5 },
  ],
  duplication: { minCodeLines: 6, minNodes: 50, minutesPerRepeatedLine: 2 },
  debtModel: { name: 'basic-cocomo-organic', scale: 2.4, exponent: 1.05, minutesPerPersonMonth: 9600 },
  churn: { lookbackDays: 90, maxCommits: 500 },
  ignore: [{ tool: 'semgrep', rule: 'no-eval', path: 'test/**', reason: 'fixtures' }, { rule: 'max-lines' }, {}],
  analyzers: [{ id: 'ts', version: '1.0.0', tools: { typescript: '5.6.0' } }, { id: 'go', version: '0.2.0', tools: {} }],
};

const bare: ProfileSettings = { id: null, languages: [], excludedPaths: [], excludedDirectories: [], rules: [], duplication: null, debtModel: null,
  churn: null, ignore: [], analyzers: [] };

const context = (extra: Partial<InspectionContext> = {}): InspectionContext => ({ exclusions: null, boundary: null, ...extra });
const details = (settings?: ProfileSettings) => ({ ...settings ? { profile: settings } : {} }) as Partial<InspectionDetails> as InspectionDetails;

const quality = (maintainability: 'A' | null, legal: 'C' | null) =>
  ({ maintainability: maintainability ? { grade: maintainability } : null, ...legal ? { legal: { grade: legal } } : {} }) as unknown as QualitySummary;

/** Coverage B, maintainability A, legal C and a high security finding, so the repometry badge reads D. */
const graded: Latest = { report, quality: quality('A', 'C'), context: context({ security: { high: 1, medium: 0, low: 0, unknown: 0 } }) };
const ungraded: Latest = { report: { ...report, lineCoverage: null }, quality: undefined, context: undefined };

function render(data: Partial<ProfileData> = {}): HTMLElement {
  resetDom('http://localhost/reports/index.html#profile');
  const container = document.createElement('main');
  document.body.append(container);
  renderProfile(container, { report, context: undefined, details: details(profile), latest: graded, ...data });
  return container;
}

const text = (node: Element | null | undefined) => node?.textContent ?? '';
const section = (scope: Element, title: string) => [...scope.querySelectorAll('section.profile-block')].find(node => text(node.querySelector('h3')) === title)!;
type Facts = Record<'Profile' | 'Plugins' | 'Change window' | 'Included' | 'Excluded paths' | 'Excluded directories', Element>;
const facts = (scope: Element): Facts => Object.fromEntries([...scope.querySelectorAll('dl.profile-facts > div')]
  .map(pair => [text(pair.querySelector('dt')), pair.querySelector('dd')!])) as Partial<Facts> as Facts;
const chips = (node: Element) => [...node.querySelectorAll('.profile-chips li')].map(text);
const rows = (table: Element) => [...table.querySelectorAll('tbody tr')].map(row => [...row.querySelectorAll('td')].map(text));
const tableOf = (scope: Element, label: string) => scope.querySelector(`table[aria-label="${label}"]`)!.closest('.profile-table')!;
const tabs = (scope: Element) => [...scope.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
const tab = (scope: Element, label: string) => tabs(scope).find(node => node.title === label)!;
const panel = (scope: Element) => scope.querySelector('[role="tabpanel"]')!;

function type(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event('input'));
}

function key(scope: Element, name: string): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
  scope.querySelector('[role="tablist"]')!.dispatchEvent(event);
  return event;
}

const tick = () => new Promise(resolve => setTimeout(resolve, 20));

test('the profile lists its analyzers with their tools, the change window and the files each language reads', () => {
  const page = render();
  assert.deepEqual([...page.querySelectorAll('section.profile-block h3')].map(text), ['Analyzers', 'Files', 'Rules', 'Rule exclusions']);
  const analyzers = facts(section(page, 'Analyzers'));
  assert.equal(text(analyzers.Profile), 'default');
  assert.deepEqual(chips(analyzers.Plugins), ['ts 1.0.0 (typescript 5.6.0)', 'go 0.2.0']);
  assert.equal(text(analyzers['Change window']), '90 days, at most 500 commits');

  const files = facts(section(page, 'Files'));
  const claims = [...files.Included.querySelectorAll('.profile-claims > li')];
  assert.deepEqual(claims.map(claim => text(claim.querySelector('.profile-claim'))), ['TypeScript', 'Go']);
  assert.deepEqual(chips(claims[0]!), ['**/*.ts', '**/*.tsx', '**/*.mts']);
  assert.equal(text(claims[1]!.querySelector('.detail')), 'Not analysed: go not found on PATH');
  assert.deepEqual(chips(files['Excluded paths']), ['dist/**']);
  assert.deepEqual(chips(files['Excluded directories']), ['**/node_modules/']);
});

test('a bare profile says what it does not have instead of leaving gaps', () => {
  const page = render({ details: details(bare) });
  const analyzers = facts(section(page, 'Analyzers'));
  assert.deepEqual(Object.keys(analyzers), []);
  const files = facts(section(page, 'Files'));
  assert.equal(text(files.Included), 'No language plugin');
  assert.equal(text(files['Excluded paths']), 'None');
  assert.equal(text(files['Excluded directories']), 'None');
  assert.equal(text(section(page, 'Rules').querySelector('.profile-table')), 'The profile records no rules.');
  assert.match(text(section(page, 'Rule exclusions').querySelector('.profile-table')), /^None\. “Ignore rule” on an issue gives the entry/);
  assert.equal(page.querySelector('table'), null);

  const older = render({ details: details({ ...bare, languages: undefined }) });
  assert.equal(text(facts(section(older, 'Files')).Included), 'Not recorded for this inspection');
});

test('the rules table names what each rule measures, its limit and what each unit past it costs, by plugin', () => {
  const page = render();
  const table = tableOf(section(page, 'Rules'), 'Rules');
  assert.deepEqual([...table.querySelectorAll('thead th')].map(text), ['Rule', 'Plugin', 'Limit', 'Cost']);
  assert.deepEqual(rows(table), [
    ['function-complexityCognitive complexity of a function', 'core', '15', '5 min per point over'],
    ['nested-control-flowDepth of nested control flow', 'core', '4', '10 min per level over'],
    ['identical-codeRepeated code', 'duplication', '6 lines, 50 nodes', '2 min per repeated line'],
    ['custom-rule', 'eslint', '1', '1 h 30 min per unit over'],
  ]);
  assert.equal(text(table.querySelector('.fx-results')), '4 rules');
  // The rules keep their controls even while the list is short.
  assert.equal(table.querySelector<HTMLInputElement>('input[type="search"]')!.placeholder, 'Search rules');
  assert.equal(text(table.querySelector('details summary')), 'All plugins');
  assert.equal(table.querySelector<HTMLElement>('nav[aria-label="Rules pages"]')!.hidden, true);
});

test('the rules search matches every word, and the plugin filter narrows to the ticked plugins', () => {
  const table = tableOf(section(render(), 'Rules'), 'Rules');
  const input = table.querySelector<HTMLInputElement>('input[type="search"]')!;
  type(input, 'core  nested');
  assert.deepEqual(rows(table).map(row => row[0]), ['nested-control-flowDepth of nested control flow']);
  assert.equal(text(table.querySelector('.fx-results')), '1 of 4 rules');
  type(input, 'no such rule');
  assert.equal(text(table.querySelector('.fx-results')), 'No rules match.');
  assert.equal(table.querySelector<HTMLElement>('.fx-table-scroll')!.hidden, true);
  type(input, '');

  const options = [...table.querySelectorAll<HTMLInputElement>('details input[type="checkbox"]')];
  assert.deepEqual(options.map(option => option.value), ['core', 'duplication', 'eslint']);
  assert.deepEqual([...table.querySelectorAll('details .fx-multi-count')].map(text), ['2', '1', '1']);
  options[2]!.checked = true;
  options[2]!.dispatchEvent(new Event('change'));
  assert.deepEqual(rows(table).map(row => row[1]), ['eslint']);
  assert.equal(text(table.querySelector('details summary')), 'eslint');
});

test('a header sorts the rules: a number column largest first on its first click, a text column from A, again to reverse', () => {
  const table = tableOf(section(render(), 'Rules'), 'Rules');
  const header = (label: string) => [...table.querySelectorAll('thead th')].find(th => text(th) === label)!;
  header('Limit').querySelector('button')!.click();
  assert.equal(header('Limit').getAttribute('aria-sort'), 'descending');
  assert.deepEqual(rows(table).map(row => row[2]), ['15', '6 lines, 50 nodes', '4', '1']);
  header('Limit').querySelector('button')!.click();
  assert.equal(header('Limit').getAttribute('aria-sort'), 'ascending');
  assert.deepEqual(rows(table).map(row => row[2]), ['1', '4', '6 lines, 50 nodes', '15']);
  header('Rule').querySelector('button')!.click();
  assert.equal(header('Rule').getAttribute('aria-sort'), 'ascending');
  assert.equal(header('Limit').hasAttribute('aria-sort'), false);
  assert.deepEqual([...table.querySelectorAll('tbody code.profile-rule')].map(text), ['custom-rule', 'function-complexity', 'identical-code', 'nested-control-flow']);
  header('Cost').querySelector('button')!.click();
  assert.deepEqual(rows(table).map(row => row[3]), ['1 h 30 min per unit over', '10 min per level over', '5 min per point over', '2 min per repeated line']);
});

test('long rule lists page by fifty, with the range beside the page buttons', () => {
  const many = { ...profile, duplication: null, rules: Array.from({ length: 120 }, (_, index) =>
    ({ plugin: 'core', rule: `rule-${String(index).padStart(3, '0')}`, limit: index, minutesPerExcess: 1 })) };
  const table = tableOf(section(render({ details: details(many) }), 'Rules'), 'Rules');
  const result = () => text(table.querySelector('.fx-results'));
  assert.equal(result(), '1–50 of 120 rules');
  // One plugin leaves nothing to filter by.
  assert.equal(table.querySelector('details'), null);
  const pages = table.querySelector<HTMLElement>('nav[aria-label="Rules pages"]')!;
  assert.equal(pages.hidden, false);
  const button = (label: string) => [...pages.querySelectorAll('button')].find(node => text(node) === label)!;
  button('Next').click();
  assert.equal(result(), '51–100 of 120 rules');
  assert.equal(text(pages.querySelector('.fx-note')), '2 of 3');
  button('Next').click();
  assert.equal(result(), '101–120 of 120 rules');
  button('Previous').click();
  assert.equal(rows(table)[0]![0], 'rule-050');
  // A sort goes back to the first page.
  [...table.querySelectorAll<HTMLButtonElement>('thead th button')].find(node => text(node) === 'Limit')!.click();
  assert.equal(result(), '1–50 of 120 rules');
  assert.equal(rows(table)[0]![2], '119');
});

test('the rule exclusions show each entry by tool and rule, where it applies and why, with the findings it skipped', () => {
  const page = render({ context: context({ ignores: { rules: [], count: 3 } }) });
  const exclusions = section(page, 'Rule exclusions');
  assert.equal(text(exclusions.querySelector('p.detail')), '3 findings skipped at this commit.');
  const table = tableOf(exclusions, 'Rule exclusions');
  assert.deepEqual([...table.querySelectorAll('thead th')].map(text), ['Rule', 'Path', 'Reason']);
  assert.deepEqual(rows(table), [['semgrep / no-eval', 'test/**', 'fixtures'], ['max-lines', 'Everywhere', ''], ['Any rule', 'Everywhere', '']]);
  // A short list is read at a glance: no search, only the tool filter.
  assert.equal(table.querySelector('input[type="search"]'), null);
  assert.deepEqual([...table.querySelectorAll<HTMLInputElement>('details input')].map(option => option.value), ['Any tool', 'semgrep']);
  assert.equal(text(table.querySelector('.fx-results')), '3 exclusions');
  const header = (label: string) => [...table.querySelectorAll('thead th')].find(th => text(th) === label)!;
  header('Path').querySelector('button')!.click();
  assert.deepEqual(rows(table).map(row => row[1]), ['Everywhere', 'Everywhere', 'test/**']);
  header('Rule').querySelector('button')!.click();
  assert.deepEqual(rows(table).map(row => row[0]), ['Any rule', 'max-lines', 'semgrep / no-eval']);
  header('Reason').querySelector('button')!.click();
  assert.deepEqual(rows(table).map(row => row[2]), ['', '', 'fixtures']);

  const one = render({ context: context({ ignores: { rules: [], count: 1 } }) });
  assert.equal(text(section(one, 'Rule exclusions').querySelector('p.detail')), '1 finding skipped at this commit.');
});

test('more than ten exclusions bring the search, which reads tool, rule, path and reason', () => {
  const ignore = Array.from({ length: 12 }, (_, index) => ({ tool: 'eslint', rule: `rule-${index}`, path: `src/${index}/**` }));
  const table = tableOf(section(render({ details: details({ ...profile, ignore: [...ignore, { reason: 'legacy code' }] }) }), 'Rule exclusions'), 'Rule exclusions');
  const input = table.querySelector<HTMLInputElement>('input[type="search"]')!;
  assert.equal(input.placeholder, 'Search exclusions');
  type(input, 'legacy');
  assert.deepEqual(rows(table), [['Any rule', 'Everywhere', 'legacy code']]);
  assert.equal(text(table.querySelector('.fx-results')), '1 of 13 exclusions');
});

test('imported scanners are listed with their versions where known', () => {
  const page = render({ context: context({ scanners: [{ name: 'semgrep', version: '1.90.0' }, { name: 'gitleaks', version: null }] }) });
  assert.deepEqual(chips(section(page, 'Imported scanners')), ['semgrep 1.90.0', 'gitleaks']);
  assert.equal(render({ context: context({ scanners: [] }) }).querySelector('.profile-block:last-child h3')!.textContent, 'Rule exclusions');
});

test('before the details arrive only the exclusions are shown, and details without a profile say so', () => {
  const loading = render({ details: undefined, context: context({ exclusions: { paths: ['generated/**'], directories: ['vendor'] } }) });
  assert.deepEqual([...loading.querySelectorAll('section.profile-block h3')].map(text), ['Files']);
  const files = facts(section(loading, 'Files'));
  assert.deepEqual(chips(files['Excluded paths']), ['generated/**']);
  assert.deepEqual(chips(files['Excluded directories']), ['**/vendor/']);
  assert.equal(section(loading, 'Files').querySelector('p.detail'), null);

  const empty = render({ details: undefined, context: context({ exclusions: { paths: [], directories: [] } }) });
  const none = facts(section(empty, 'Files'));
  assert.equal(text(none['Excluded paths']), 'None');
  assert.equal(text(none['Excluded directories']), 'None');

  const unrecorded = render({ details: details(), context: undefined });
  const block = section(unrecorded, 'Files');
  assert.equal(block.querySelector('dl'), null);
  assert.equal(text(block.querySelector('p.detail')), 'This inspection did not record its profile.');
});

test('the sidebar shows every badge with its grade, the Repometry badge first, as the lowest measured grade', () => {
  const page = render();
  const aside = page.querySelector('aside[aria-label="Badges"]')!;
  assert.deepEqual(tabs(aside).map(node => node.querySelector('img')!.alt),
    ['Repometry: D', 'Maintainability: A', 'Coverage: B', 'Security: D', 'Legal: C']);
  assert.deepEqual(tabs(aside).map(node => node.querySelector('img')!.getAttribute('src')),
    ['./repometry.svg', './maintainability.svg', './coverage.svg', './security.svg', './legal.svg']);
  assert.equal(text(aside.querySelector('.profile-badge-note')), 'Badges show the latest inspection; their links work once the report is hosted.');

  const body = panel(aside);
  assert.equal(tab(aside, 'Repometry').getAttribute('aria-selected'), 'true');
  assert.equal(body.getAttribute('aria-labelledby'), 'profile-badge-repometry');
  assert.equal(text(body.querySelector('h3')), 'Repometry');
  assert.equal(text(body.querySelector('p.fx-note')), 'The lowest grade of the measured chapters.');
  assert.equal(body.querySelector('.profile-scale'), null);
  const snippets = [...body.querySelectorAll('.profile-snippet-block')].map(block => [text(block.querySelector('h4')), text(block.querySelector('code'))]);
  assert.deepEqual(snippets, [
    ['Markdown', '[![Repometry](http://localhost/reports/repometry.svg)](http://localhost/reports/)'],
    ['HTML', '<a href="http://localhost/reports/"><img src="http://localhost/reports/repometry.svg" alt="Repometry"></a>'],
  ]);
  assert.deepEqual([...body.querySelectorAll('button')].map(button => button.getAttribute('aria-label')),
    ['Copy the repometry badge as Markdown', 'Copy the repometry badge as HTML']);
});

test('a chapter badge shows its scale with the current grade, and its snippets open its Overview tab', () => {
  const aside = render().querySelector('aside[aria-label="Badges"]')!;
  tab(aside, 'Coverage').click();
  assert.equal(tab(aside, 'Coverage').getAttribute('aria-selected'), 'true');
  assert.equal(tab(aside, 'Coverage').tabIndex, 0);
  assert.equal(tab(aside, 'Repometry').getAttribute('aria-selected'), 'false');
  assert.equal(tab(aside, 'Repometry').tabIndex, -1);
  const body = panel(aside);
  assert.equal(body.getAttribute('aria-labelledby'), 'profile-badge-coverage');
  const grades = [...body.querySelectorAll<HTMLElement>('.profile-scale-grade')];
  assert.deepEqual(grades.map(text), ['A', 'B', 'C', 'D', 'F']);
  assert.deepEqual(grades.filter(grade => grade.getAttribute('aria-current') === 'true').map(text), ['B']);
  assert.deepEqual([...body.querySelectorAll('.profile-scale-words span')].map(text), ['90%+', '80%+', '70%+', '60%+', '<60%']);
  assert.equal(text(body.querySelector('code')), '[![Coverage](http://localhost/reports/coverage.svg)](http://localhost/reports/#overview?area=coverage)');
  assert.equal(body.querySelectorAll('p.fx-note').length, 0);

  tab(aside, 'Security').click();
  assert.deepEqual([...panel(aside).querySelectorAll('.profile-scale-words span')].map(text),
    ['No findings', 'Low risk', 'Medium risk', 'High risk', 'Critical risk']);
  assert.equal(text(panel(aside).querySelector('[aria-current="true"]')), 'D');

  tab(aside, 'Maintainability').click();
  assert.equal(text(panel(aside).querySelector('p.fx-note')),
    'Debt ratio: remediation time over the time to write the code, by basic COCOMO (organic): 2.4 × KLOC^1.05 person-months of 160 hours.');
});

test('the picked badge stays picked when the page is drawn again', () => {
  const aside = render().querySelector('aside[aria-label="Badges"]')!;
  tab(aside, 'Legal').click();
  const again = render().querySelector('aside[aria-label="Badges"]')!;
  assert.equal(tab(again, 'Legal').getAttribute('aria-selected'), 'true');
  assert.equal(text(panel(again).querySelector('h3')), 'Legal');
  assert.equal(text(panel(again).querySelector('[aria-current="true"]')), 'C');
});

test('arrow keys move between the badges and wrap around, Home and End jump to the ends', () => {
  const aside = render().querySelector('aside[aria-label="Badges"]')!;
  tab(aside, 'Repometry').click();
  const selected = () => tabs(aside).find(node => node.getAttribute('aria-selected') === 'true')!.title;
  assert.ok(key(aside, 'ArrowRight').defaultPrevented);
  assert.equal(selected(), 'Maintainability');
  assert.equal(document.activeElement, tab(aside, 'Maintainability'));
  key(aside, 'ArrowLeft');
  key(aside, 'ArrowLeft');
  assert.equal(selected(), 'Legal');
  key(aside, 'ArrowRight');
  assert.equal(selected(), 'Repometry');
  key(aside, 'End');
  assert.equal(selected(), 'Legal');
  key(aside, 'Home');
  assert.equal(selected(), 'Repometry');
  const other = key(aside, 'Enter');
  assert.equal(other.defaultPrevented, false);
  assert.equal(selected(), 'Repometry');
});

test('without measurements every badge reads not measured, and each chapter says why it shows a dash', () => {
  const aside = render({ latest: ungraded, details: details({ ...profile, debtModel: null }) }).querySelector('aside[aria-label="Badges"]')!;
  assert.deepEqual(tabs(aside).map(node => node.querySelector('img')!.alt), ['Repometry: not measured', 'Maintainability: not measured',
    'Coverage: not measured', 'Security: not measured', 'Legal: not measured']);
  const why = (label: string) => {
    tab(aside, label).click();
    assert.equal(panel(aside).querySelector('[aria-current]'), null);
    return [...panel(aside).querySelectorAll('p.fx-note')].map(text);
  };
  assert.deepEqual(why('Repometry'), ['The lowest grade of the measured chapters.']);
  assert.deepEqual(why('Maintainability'), ['Debt ratio: remediation time over the estimated time to write the code.',
    'This inspection could not be graded, so the badge reads a dash.']);
  assert.deepEqual(why('Coverage'), ['No coverage report, so the badge reads a dash.']);
  assert.deepEqual(why('Security'), ['No scanner report, so the badge reads a dash.']);
  assert.deepEqual(why('Legal'), ['No lockfile or license check, so the badge reads a dash.']);

  // An empty coverage report grades nothing either, and a debt model of another name is named as it is.
  const other = render({ latest: { ...ungraded, report: { ...report, lineCoverage: { covered: 0, total: 0 } } },
    details: details({ ...profile, debtModel: { name: 'custom-model', scale: 3, exponent: 1.12, minutesPerPersonMonth: 9000 } }) });
  const otherAside = other.querySelector('aside[aria-label="Badges"]')!;
  assert.equal(tab(otherAside, 'Coverage').querySelector('img')!.alt, 'Coverage: not measured');
  tab(otherAside, 'Maintainability').click();
  assert.equal(text(panel(otherAside).querySelector('p.fx-note')),
    'Debt ratio: remediation time over the time to write the code, by custom-model: 3 × KLOC^1.12 person-months of 150 hours.');
  tab(otherAside, 'Repometry').click();
});

test('a copy button puts its snippet on the clipboard, or selects it where the browser refuses', async () => {
  const navigator = globalThis.navigator as unknown as Record<string, unknown>;
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  let copied = '';
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (value: string) => { copied = value; } } });
  try {
    const aside = render().querySelector('aside[aria-label="Badges"]')!;
    tab(aside, 'Repometry').click();
    const [markdown, html] = [...panel(aside).querySelectorAll<HTMLButtonElement>('button.profile-copy')];
    html!.click();
    await tick();
    assert.equal(copied, '<a href="http://localhost/reports/"><img src="http://localhost/reports/repometry.svg" alt="Repometry"></a>');
    assert.ok(html!.classList.contains('fx-copied'));
    assert.ok(!markdown!.classList.contains('fx-copied'));

    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    markdown!.click();
    await tick();
    assert.equal(getSelection()?.toString(), '[![Repometry](http://localhost/reports/repometry.svg)](http://localhost/reports/)');
  } finally {
    if (original) Object.defineProperty(navigator, 'clipboard', original);
    else delete navigator.clipboard;
  }
});
