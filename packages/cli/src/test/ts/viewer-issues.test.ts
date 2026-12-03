import { resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import type { Finding } from '@repometry/report/internal/json/wire/domain-types.js';
import { fileMetricsSchema } from '@repometry/report/internal/json/wire/file-metrics-model.js';
import type { InspectionDetails } from '@repometry/report/internal/json/wire/inspection-details-model.js';
import type { LinkOptions, Metrics, Navigation, View } from '@repometry/report/internal/html/app/viewer-inspection.js';
import { issuesView } from '@repometry/report/internal/html/app/viewer-issues.js';
import { issueGroup } from '@repometry/report/internal/html/app/viewer-issue-group.js';

/** Links as the tests read them: the view, then the options in the order given. */
function href(view: View, options: LinkOptions = {}): string {
  const query = Object.entries(options).filter(([, value]) => value !== undefined && value !== '').map(([key, value]) => `${key}=${value}`).join('&');
  return `#${view}${query ? `?${query}` : ''}`;
}

function navigation(extra: Partial<Navigation> = {}): Navigation {
  return { directory: '', file: '', href, ...extra };
}

const file = (path: string): Metrics => ({ path, lines: 10, functions: 1, complexity: null, lineCoverage: null, diagnosticCount: 0 });

function details(findings: Finding[] | undefined, paths: string[] = ['src/a.ts', 'src/b.ts', 'src/c.ts']): InspectionDetails {
  return {
    metrics: { schema: fileMetricsSchema, subject: { kind: 'commit', id: 'a'.repeat(40) }, generatedAt: '2026-11-01T00:00:00Z',
      status: 'complete', scope: { files: paths.length, parsed: paths.length }, files: paths.map(file), directories: [],
      unassignedDiagnostics: 0, hotspots: { complexity: [], missedLines: [] } },
    functions: [], diagnostics: [], findings,
  };
}

const finding = (rule: string, extra: Partial<Finding> = {}): Finding =>
  ({ tool: 'eslint', rule, category: 'lint', level: 'medium', message: `${rule} broken`, path: 'src/a.ts', line: 2, endLine: 2, ...extra });

const sample = [
  finding('no-var'),
  finding('no-var', { path: 'src/b.ts', line: 4, effortMinutes: 5 }),
  finding('eval', { tool: 'semgrep', category: 'security', level: 'critical', effortMinutes: 30 }),
  finding('long-function', { tool: 'repometry', category: 'structure', level: 'high', path: 'src/c.ts', message: 'run is too long' }),
  finding('no-var', { tool: 'other', path: 'lib/gone.ts' }),
];

function mount(view: HTMLElement): HTMLElement {
  document.body.append(view);
  return view;
}

const texts = (root: ParentNode, selector: string) => [...root.querySelectorAll(selector)].map(node => node.textContent?.trim());
const factsOf = (root: ParentNode) => Object.fromEntries([...root.querySelectorAll('dl.fx-kv > div')]
  .map(pair => [pair.querySelector('dt')!.textContent, pair.querySelector('dd')!.textContent]));
const aside = (view: HTMLElement) => view.querySelector<HTMLElement>('aside[aria-label="Findings summary"]')!;
const status = (view: HTMLElement) => view.querySelector<HTMLElement>('.fx-results')!;
const segment = (view: HTMLElement, name: string) =>
  [...view.querySelectorAll<HTMLButtonElement>('[aria-label="Severity"] button')].find(button => button.textContent === name)!;

function tick(view: HTMLElement, group: string, value: string): void {
  const box = view.querySelector<HTMLInputElement>(`[role="group"][aria-label="${group}"] input[value="${value}"]`)!;
  box.checked = !box.checked;
  box.dispatchEvent(new Event('change'));
}

function open(group: HTMLDetailsElement): HTMLDetailsElement {
  group.open = true;
  group.dispatchEvent(new Event('toggle'));
  return group;
}

const settle = () => new Promise(resolve => setTimeout(resolve, 20));

beforeEach(() => resetDom('http://localhost/#issues'));

test('an inspection without findings data asks for a reinspection', () => {
  const view = issuesView(details(undefined), navigation());
  assert.equal(view.textContent, 'Findings are unavailable for this inspection. Reinspect this commit to collect them.');
});

test('a commit without findings says so, and a file without findings links back to all of them', () => {
  assert.equal(issuesView(details([]), navigation()).textContent, 'No findings recorded for this commit.');
  const view = issuesView(details(sample), navigation({ file: 'src/none.ts' }));
  assert.equal(view.querySelector('.fx-file-heading code')?.textContent, 'src/none.ts');
  assert.equal(view.querySelector('.fx-file-heading a')?.getAttribute('href'), '#issues');
  assert.equal(view.querySelector('.fx-note')?.textContent, 'No findings recorded for this file.');
});

test('findings group by rule, the most severe first, then the most frequent, then by name', () => {
  const view = mount(issuesView(details([...sample, finding('alpha'), finding('alpha', { path: 'src/b.ts' })]), navigation()));
  assert.deepEqual(texts(view, '.fx-issue-summary strong'), ['eval', 'long-function', 'alpha', 'no-var', 'no-var']);
  assert.deepEqual(texts(view, '.fx-issue-summary .fx-note'), ['semgrep · Security', 'repometry · Structure', 'eslint · Lint', 'eslint · Lint', 'other · Lint']);
  assert.deepEqual(texts(view, '.fx-issue-count'), ['1 occurrence · 30 min', '1 occurrence', '2 occurrences', '2 occurrences · 5 min', '1 occurrence']);
  // The count and the effort are separate parts, so a long pair wraps inside its column instead of over the badge.
  assert.deepEqual(texts(view, '.fx-issue-count > span'), ['1 occurrence ·', '30 min', '1 occurrence', '2 occurrences', '2 occurrences ·', '5 min', '1 occurrence']);
  assert.deepEqual([...view.querySelectorAll<HTMLElement>('.fx-issue-summary .fx-state')].map(badge => badge.dataset.state),
    ['critical', 'high', 'medium', 'medium', 'medium']);
  // The status line speaks to screen readers only while something matches.
  assert.equal(status(view).textContent, '7 findings in 5 rules');
  assert.ok(status(view).classList.contains('visually-hidden'));
});

test('the summary counts the findings, their rules, effort, severities, categories and the most affected files', () => {
  const view = mount(issuesView(details(sample), navigation()));
  assert.deepEqual(factsOf(aside(view).querySelector('dl')!), {
    Findings: '5', Rules: '4', 'Remediation time': '35 min', Critical: '1', High: '1', Medium: '3',
  });
  const categories = aside(view).querySelectorAll('section')[0]!;
  assert.equal(categories.querySelector('h3')?.textContent, 'By category');
  assert.deepEqual(factsOf(categories), { Lint: '3', Security: '1', Structure: '1' });
  const places = aside(view).querySelectorAll('section')[1]!;
  assert.equal(places.querySelector('h3')?.textContent, 'Most affected files');
  // Equal counts follow the full path.
  assert.deepEqual(texts(places, 'li .fx-top-file'), ['a.ts', 'gone.ts', 'b.ts', 'c.ts']);
  assert.deepEqual(texts(places, 'li .fx-function-score'), ['2', '1', '1', '1']);
  // A file the inspection has opens its own findings; one it does not have is only named.
  assert.equal(places.querySelector('a.fx-top-file')?.getAttribute('href'), '#issues?file=src/a.ts');
  const gone = places.querySelectorAll<HTMLElement>('.fx-top-file')[1]!;
  assert.equal(gone.tagName, 'SPAN');
  assert.equal(gone.title, 'lib/gone.ts');
});

test('one severity, one category and no effort leave those figures out of the summary', () => {
  const view = mount(issuesView(details([finding('no-var'), finding('eqeqeq', { path: undefined, line: undefined })]), navigation()));
  assert.deepEqual(factsOf(aside(view).querySelector('dl')!), { Findings: '2', Rules: '2' });
  assert.deepEqual(texts(aside(view), 'h3'), ['Most affected files']);
  // A single severity is no choice: the switch stays off the toolbar, and the tool and category menus hide themselves.
  assert.equal(view.querySelector('[aria-label="Severity"]'), null);
  assert.ok([...view.querySelectorAll<HTMLDetailsElement>('details.fx-multi')].every(menu => menu.hidden));
});

test('the severity switch narrows the list and the address remembers it', () => {
  const view = mount(issuesView(details(sample), navigation()));
  assert.deepEqual(texts(view, '[aria-label="Severity"] button'), ['All', 'Critical', 'High', 'Medium']);
  segment(view, 'High').click();
  assert.deepEqual(texts(view, '.fx-issue-summary strong'), ['long-function']);
  assert.equal(location.hash, '#issues?level=high');
  segment(view, 'All').click();
  assert.equal(view.querySelectorAll('.fx-issue').length, 4);
  assert.equal(location.hash, '#issues');
});

test('a link may open the list filtered by a search, a severity and categories', () => {
  const view = mount(issuesView(details(sample), navigation({ query: 'NO-VAR', level: 'medium', category: 'lint,unknown' })));
  assert.equal(view.querySelector<HTMLInputElement>('input[type="search"]')!.value, 'NO-VAR');
  assert.equal(segment(view, 'Medium').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(texts(view, '.fx-issue-summary strong'), ['no-var', 'no-var']);
  const category = view.querySelector<HTMLElement>('[role="group"][aria-label="Category"]')!.closest('details')!;
  assert.equal(category.querySelector('summary')?.textContent, 'Lint');
  assert.ok(category.classList.contains('fx-multi-active'));
  // A severity the list does not hold opens on all of them.
  const loose = mount(issuesView(details(sample), navigation({ level: 'low' })));
  assert.equal(segment(loose, 'All').getAttribute('aria-pressed'), 'true');
});

test('the search, the tools and the categories filter together, and nothing left says so', () => {
  const view = mount(issuesView(details(sample), navigation()));
  const search = view.querySelector<HTMLInputElement>('input[type="search"]')!;
  // Related places are searched too.
  search.value = 'gone';
  search.dispatchEvent(new Event('input'));
  assert.deepEqual(texts(view, '.fx-issue-summary .fx-note'), ['other · Lint']);
  assert.equal(location.hash, '#issues?query=gone');
  search.value = '';
  search.dispatchEvent(new Event('input'));
  tick(view, 'Tool', 'eslint');
  assert.deepEqual(texts(view, '.fx-issue-summary strong'), ['no-var']);
  tick(view, 'Category', 'security');
  assert.equal(view.querySelectorAll('.fx-issue').length, 0);
  assert.equal(status(view).textContent, 'No findings match these filters.');
  assert.ok(!status(view).classList.contains('visually-hidden'));
  assert.equal(location.hash, '#issues?category=security');
  assert.deepEqual(factsOf(aside(view).querySelector('dl')!), { Findings: '0', Rules: '0' });
});

test('a file’s findings include those that only relate to it, and the address keeps the file', () => {
  const related = finding('dup', { category: 'duplication', path: 'src/c.ts', related: [{ path: 'src/b.ts', line: 1, endLine: 3 }] });
  const view = mount(issuesView(details([...sample, related]), navigation({ file: 'src/b.ts' })));
  assert.deepEqual(texts(view, '.fx-issue-summary strong'), ['dup', 'no-var']);
  tick(view, 'Category', 'duplication');
  assert.equal(location.hash, '#issues?file=src/b.ts&category=duplication');
});

test('more than a page of rules pages through them', () => {
  const many = Array.from({ length: 51 }, (_, index) => finding(`rule-${String(index).padStart(2, '0')}`));
  const view = mount(issuesView(details(many), navigation()));
  const pages = view.querySelector<HTMLElement>('nav[aria-label="Finding pages"]')!;
  assert.equal(pages.hidden, false);
  assert.equal(pages.querySelector('.fx-note')?.textContent, '1 of 2');
  assert.equal(view.querySelectorAll('.fx-issue').length, 50);
  const [previous, next] = [...pages.querySelectorAll('button')];
  assert.equal(previous!.disabled, true);
  next!.click();
  assert.deepEqual(texts(view, '.fx-issue-summary strong'), ['rule-50']);
  assert.equal(pages.querySelector('.fx-note')?.textContent, '2 of 2');
  previous!.click();
  assert.equal(view.querySelectorAll('.fx-issue').length, 50);
});

test('a group builds its occurrences only once opened, each with its place, effort, message and other places', () => {
  const files = new Set(['src/a.ts', 'src/b.ts']);
  const group = issueGroup([
    finding('dup', { category: 'duplication', path: 'src/a.ts', line: 3, endLine: 9, effortMinutes: 90,
      related: [{ path: 'src/b.ts', line: 1, endLine: 7 }, { path: 'vendor/x.ts', line: 2, endLine: 2 }] }),
    finding('dup', { category: 'duplication', path: 'vendor/y.ts', line: undefined, endLine: undefined }),
  ], navigation(), files);
  assert.equal(group.querySelectorAll('.fx-occurrence').length, 0);
  open(group);
  open(group);
  const [first, second] = [...group.querySelectorAll('.fx-occurrence')];
  assert.equal(group.querySelectorAll('.fx-occurrence').length, 2);
  assert.equal((group.querySelector('.fx-occurrences') as HTMLElement).dataset.level, 'medium');
  const place = first!.querySelector('a.fx-location')!;
  assert.equal(place.textContent, 'src/a.ts:3–9');
  assert.equal(place.getAttribute('href'), '#metrics?directory=src&file=src/a.ts&line=3');
  assert.equal(first!.querySelector('.fx-occurrence-effort')?.textContent, '1 h 30 min');
  assert.equal(first!.querySelector('.fx-occurrence-message')?.textContent, 'dup broken');
  assert.deepEqual(texts(first!, '.fx-event-paths li'), ['Also src/b.ts:1–7', 'vendor/x.ts:2']);
  assert.equal(first!.querySelector('.fx-event-paths a')?.getAttribute('href'), '#metrics?directory=src&file=src/b.ts&line=1');
  // A place the inspection does not hold is named, not linked; without a source there is no excerpt.
  assert.equal(second!.querySelector('code.fx-location')?.textContent, 'vendor/y.ts');
  assert.equal(group.querySelector('.fx-occurrence-code'), null);
});

test('a license finding names its dependency before the lockfile line', () => {
  const group = open(issueGroup([finding('license', { category: 'legal', anchor: 'left-pad', path: 'package-lock.json', line: 40 }),
    finding('license', { category: 'legal', anchor: '(file)', path: 'package-lock.json', line: 1 })], navigation(), new Set()));
  assert.deepEqual(texts(group, '.fx-component'), ['left-pad']);
  assert.equal(group.querySelector('.fx-issue-summary .fx-note')?.textContent, 'eslint · Legal');
});

test('an opened occurrence shows the lines it points at, and names an anonymous function by its first line', async () => {
  const requested: string[] = [];
  const source = async (path: string) => {
    requested.push(path);
    return 'const a = 1;\nexport const run = () => {\n  work();\n  more();\n};\n';
  };
  const group = issueGroup([finding('complex', { message: '(anonymous) is too complex', line: 2, endLine: 4 })],
    navigation({ source }), new Set(['src/a.ts']));
  await settle();
  assert.deepEqual(requested, []);
  open(group);
  await settle();
  assert.deepEqual(requested, ['src/a.ts']);
  const excerpt = group.querySelector('.fx-occurrence-code .src-excerpt')!;
  assert.deepEqual(texts(excerpt, '.src-number'), ['1', '2', '3', '4']);
  assert.deepEqual(texts(excerpt, '.src-range .src-number'), ['2', '3', '4']);
  const message = group.querySelector('.fx-occurrence-message')!;
  assert.equal(message.querySelector('code.fx-occurrence-name')?.textContent, 'export const run = () => {');
  assert.equal(message.textContent, 'export const run = () => { is too complex');
});

test('a long range shows its head and links to the rest; a named function keeps its message', async () => {
  const text = Array.from({ length: 20 }, (_, index) => `line${index + 1}();`).join('\n');
  const group = open(issueGroup([finding('long', { line: 2, endLine: 15 })], navigation({ source: async () => text }), new Set(['src/a.ts'])));
  await settle();
  const more = group.querySelector<HTMLAnchorElement>('a.src-more')!;
  assert.equal(more.textContent, '⋯ 9 more lines, to line 15');
  assert.equal(more.getAttribute('href'), '#metrics?directory=src&file=src/a.ts&line=7');
  assert.equal(group.querySelector('.fx-occurrence-message')?.textContent, 'long broken');
});

test('an advisory or another anchored finding is ignored on its own, in its file, with a way to widen it', () => {
  const advisory = open(issueGroup([finding('vulnerable-dependency', { tool: 'advisories', category: 'dependency', path: 'package-lock.json',
    anchor: 'CVE-2026-13149' })], navigation(), new Set()));
  assert.deepEqual(JSON.parse(advisory.querySelector('textarea')!.value), { plugin: 'advisories', check: 'vulnerable-dependency',
    path: 'package-lock.json', anchor: 'CVE-2026-13149', reason: 'Why this finding is accepted' });
  assert.match(advisory.querySelector('.fx-ignore .fx-note')!.textContent!,
    /It matches this advisory in the file shown\. Remove path to match it in every file\.$/);
  const named = open(issueGroup([finding('function-complexity', { tool: 'repometry', anchor: 'run' })], navigation(), new Set()));
  assert.equal(JSON.parse(named.querySelector('textarea')!.value).anchor, 'run');
  assert.match(named.querySelector('.fx-ignore .fx-note')!.textContent!, /It matches this finding in the file shown\./);
  const whole = open(issueGroup([finding('license', { anchor: '(file)' })], navigation(), new Set()));
  assert.equal(JSON.parse(whole.querySelector('textarea')!.value).anchor, undefined);
  assert.match(whole.querySelector('.fx-ignore .fx-note')!.textContent!, /It matches this rule in the file shown\.$/);
});

test('an excerpt deep in a long file widens its gutter to the widest line number, so no number wraps', async () => {
  const text = Array.from({ length: 12_000 }, (_, index) => `line${index + 1}();`).join('\n');
  const deep = open(issueGroup([finding('deep', { line: 4527, endLine: 4530 })], navigation({ source: async () => text }), new Set(['src/a.ts'])));
  await settle();
  const excerpt = deep.querySelector<HTMLElement>('.src-excerpt')!;
  assert.deepEqual(texts(excerpt, '.src-number'), ['4526', '4527', '4528', '4529', '4530']);
  assert.equal(excerpt.style.getPropertyValue('--digits'), '4');
  const deeper = open(issueGroup([finding('deeper', { line: 10_001 })], navigation({ source: async () => text }), new Set(['src/a.ts'])));
  await settle();
  assert.equal(deeper.querySelector<HTMLElement>('.src-excerpt')!.style.getPropertyValue('--digits'), '5');
});

test('an advisory ID in a message is a link to its record, and the message is never read as markup', () => {
  const message = 'brace-expansion 1.1.12 is affected by CVE-2026-13149: <b>ReDoS</b>, also GHSA-v6h2-p8h4-qcjw. Fixed in 5.0.7.';
  const group = open(issueGroup([finding('vulnerable-dependency', { category: 'dependency', message })], navigation(), new Set()));
  const paragraph = group.querySelector('.fx-occurrence-message')!;
  assert.equal(paragraph.textContent, message);
  assert.equal(paragraph.querySelector('b'), null);
  const anchors = [...paragraph.querySelectorAll('a')];
  assert.deepEqual(anchors.map(anchor => [anchor.textContent, anchor.getAttribute('href'), anchor.target, anchor.rel]), [
    ['CVE-2026-13149', 'https://www.cve.org/CVERecord?id=CVE-2026-13149', '_blank', 'noopener noreferrer'],
    ['GHSA-v6h2-p8h4-qcjw', 'https://github.com/advisories/GHSA-v6h2-p8h4-qcjw', '_blank', 'noopener noreferrer'],
  ]);
});

test('a source that cannot load leaves a link to the forge, or nothing at all', async () => {
  const sourcePage = (path: string, line?: number) => ({ href: `https://example.test/${path}#L${line}`, provider: 'GitHub' });
  const linked = open(issueGroup([finding('x')], navigation({ source: async () => null, sourcePage }), new Set(['src/a.ts'])));
  await settle();
  const away = linked.querySelector<HTMLElement>('.fx-occurrence-code')!;
  assert.ok(away.classList.contains('fx-occurrence-away'));
  const forge = away.querySelector('a')!;
  assert.equal(forge.textContent, 'View on GitHub');
  assert.equal(forge.getAttribute('href'), 'https://example.test/src/a.ts#L2');
  assert.equal(forge.getAttribute('target'), '_blank');
  const bare = open(issueGroup([finding('x')], navigation({ source: async () => null, sourcePage: () => null }), new Set(['src/a.ts'])));
  await settle();
  assert.equal(bare.querySelector('.fx-occurrence-code'), null);
});

test('each occurrence offers the profile entry that ignores it, in its file or across the repository', () => {
  const group = open(issueGroup([finding('no-var'), finding('no-var', { path: '../outside.ts' }), finding('no-var', { tool: ' ' })],
    navigation(), new Set()));
  const [inFile, everywhere, none] = [...group.querySelectorAll('.fx-occurrence')];
  const code = inFile!.querySelector<HTMLTextAreaElement>('textarea[aria-label="Profile ignore rule JSON"]')!;
  assert.deepEqual(JSON.parse(code.value), { plugin: 'eslint', check: 'no-var', path: 'src/a.ts', reason: 'Why this finding is accepted' });
  assert.equal(code.readOnly, true);
  assert.equal(String(code.rows), '6');
  assert.equal(inFile!.querySelector('.fx-ignore .fx-note')!.textContent, 'Add this entry to the profile’s ignore array, give your reason, '
    + 'and rerun the inspection. It matches this rule in the file shown.');
  assert.deepEqual(JSON.parse(everywhere!.querySelector('textarea')!.value), { plugin: 'eslint', check: 'no-var', reason: 'Why this finding is accepted' });
  assert.match(everywhere!.querySelector('.fx-ignore .fx-note')!.textContent!, /across the repository/);
  // A blank tool would make an entry the profile cannot read back: no snippet is offered.
  assert.equal(none!.querySelector('.fx-ignore'), null);
});

test('the ignore entry copies to the clipboard, or is selected for the reader’s own shortcut where the browser refuses', async () => {
  const group = open(issueGroup([finding('no-var')], navigation(), new Set()));
  document.body.append(group);
  const copy = group.querySelector<HTMLButtonElement>('button.fx-copy')!;
  const feedback = group.querySelector<HTMLElement>('.fx-copy-status')!;
  const written: string[] = [];
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { written.push(text); } } });
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    copy.click();
    for (let round = 0; round < 5; round++) await Promise.resolve();
    assert.deepEqual(written.map(text => JSON.parse(text)), [{ plugin: 'eslint', check: 'no-var', path: 'src/a.ts', reason: 'Why this finding is accepted' }]);
    assert.equal(copy.title, 'Copied');
    assert.equal(feedback.textContent, 'Copied.');
    assert.ok(feedback.classList.contains('visually-hidden'));
    mock.timers.tick(1500);
    assert.equal(copy.title, 'Copy rule');
    assert.equal(feedback.textContent, '');
  } finally {
    mock.timers.reset();
  }
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('denied'); } } });
  try {
    copy.click();
    await settle();
    assert.equal(feedback.textContent, 'Rule selected. Press your copy shortcut.');
    assert.ok(!feedback.classList.contains('visually-hidden'));
    assert.equal(document.activeElement, group.querySelector('textarea'));
  } finally {
    if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
  }
});
