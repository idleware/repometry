import { loadShell, resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { changeSchema, validViewerChange } from '@repometry/report/internal/json/wire/change-model.js';
import type { ViewerChange } from '@repometry/report/internal/json/wire/change-model.js';
import { changeView, showChange } from '@repometry/report/internal/html/app/viewer-changes.js';
import { viewerChange } from '@repometry/report/internal/json/projections/viewer-change.js';
import type { Report } from '@repometry/core/internal/model/report.js';
import { summarySchema } from '@repometry/report/internal/json/wire/summary-model.js';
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


/** A change that renames a JSON file to YAML, and edits a file the base inspection read as JSON and the head as TypeScript. */
const renamed: ViewerChange = { ...result, review: { ...result.review, changedFiles: 2, issues: [] },
  languages: [{ id: 'typescript', label: 'TypeScript', analysed: true, syntax: { keywords: ['const'] } },
    { id: 'yaml', label: 'YAML', analysed: false }, { id: 'json', label: 'JSON', analysed: false }],
  files: [{ ...result.files[0]!, path: 'src/view.ts', previous: 'src/view.ts', language: 0, previousLanguage: 2 },
    { path: 'config/settings.yaml', previous: 'config/settings.json', added: [{ first: 1, last: 1 }], removed: [{ first: 1, last: 1 }],
      whole: false, coverage: null, language: 1, previousLanguage: 2 }] };

async function openSource(t: TestContext, change: ViewerChange, path: string, side: 'head' | 'base', text: string) {
  resetDom('http://localhost/');
  useSources({ provider: 'local', url: './sources/{revision}/{path}' });
  t.mock.method(globalThis, 'fetch', async () => new Response(text));
  t.mock.method(window, 'scrollTo', (_options: ScrollToOptions) => undefined);
  const page = changeView(change);
  document.body.append(page);
  location.hash = `#changes?path=${encodeURIComponent(path)}&side=${side}`;
  window.dispatchEvent(new Event('hashchange'));
  await new Promise(resolve => setImmediate(resolve));
  return [...page.querySelectorAll('.src-code > span')].map(node => [node.className, node.textContent]);
}

test('a changed file is coloured by the language its side of the change records', async t => {
  assert.deepEqual(await openSource(t, renamed, 'src/view.ts', 'head', 'const a = 1;\n'), [['tok-k', 'const'], ['tok-n', '1']]);
  assert.deepEqual(await openSource(t, renamed, 'src/view.ts', 'base', '{"a": 1}\n'), [['tok-p', '"a"'], ['tok-n', '1']]);
  assert.deepEqual(await openSource(t, renamed, 'config/settings.json', 'base', '{"a": 1}\n'), [['tok-p', '"a"'], ['tok-n', '1']]);
  assert.deepEqual(await openSource(t, renamed, 'config/settings.yaml', 'head', 'a: 1\n'), [['tok-p', 'a'], ['tok-n', '1']]);
});

test('code embedded in a changed file is coloured by a language of the inspection that no changed file is in', async t => {
  const page: ViewerChange = { ...result, review: { ...result.review, issues: [] }, languages: [{ id: 'html', label: 'HTML', analysed: false },
    { id: 'typescript', label: 'TypeScript', analysed: true, syntax: { keywords: ['const'] } }],
    files: [{ ...result.files[0]!, path: 'web/index.html', previous: 'web/index.html', language: 0, previousLanguage: 0 }] };
  const runs = await openSource(t, page, 'web/index.html', 'head', '<script lang="ts">\nconst a = 1;\n</script>\n');
  assert.ok(runs.some(([kind, value]) => kind === 'tok-k' && value === 'const'), JSON.stringify(runs));
});

/** An inspection that read the given files in the given languages, and describes those languages as given. */
function inspection(files: Readonly<Record<string, string>>, languages: readonly { id: string; label: string }[]): Report {
  return { schema: 'urn:repometry:schema:report:2', subject: { kind: 'commit', id: head }, generatedAt: '2026-01-01T00:00:00.000Z',
    appliedConfig: {}, definitions: {}, scope: { files: 1, parsed: 1 }, status: 'complete', measurements: [], diagnostics: [],
    pluginData: { metrics: [], measured: [], rules: [], products: {}, languages,
      inventory: Object.entries(files).map(([path, language]) => ({ path, language, lines: 1, analysed: true })) } } as Report;
}

test('a change lists the head inspection\'s languages, then those only the base has, each described once', () => {
  const change = viewerChange({ ...result.review, changedFiles: 2 }, result.reason,
    { files: [{ path: 'src/a.ts', previous: 'src/a.rb', added: [], removed: [], whole: false, hunks: [] },
      { path: 'src/b.ts', previous: 'src/b.ts', added: [], removed: [], whole: false, hunks: [] }] }, [],
    { head: inspection({ 'src/a.ts': 'typescript', 'src/b.ts': 'typescript', 'docs/x.md': 'markdown' },
      [{ id: 'typescript', label: 'Head TypeScript' }, { id: 'markdown', label: 'Markdown' }]),
    base: inspection({ 'src/a.rb': 'ruby', 'src/b.ts': 'typescript' }, [{ id: 'typescript', label: 'Base TypeScript' }, { id: 'ruby', label: 'Ruby' }]) });
  assert.deepEqual(change.languages?.map(({ id, label }) => [id, label]),
    [['typescript', 'Head TypeScript'], ['markdown', 'Markdown'], ['ruby', 'Ruby']]);
  assert.deepEqual(change.files.map(({ language, previousLanguage }) => [language, previousLanguage]), [[0, 2], [0, 0]]);
  assert.ok(validViewerChange(change));
});

test('a change without languages shows its sources as plain text', async t => {
  const { languages: _languages, ...plain } = renamed;
  assert.deepEqual(await openSource(t, { ...plain, files: plain.files.map(({ language: _l, previousLanguage: _p, ...file }) => file) },
    'src/view.ts', 'head', 'const a = 1;\n'), []);
});

test('a change bundle is refused when its languages or their indexes are out of shape', () => {
  assert.ok(validViewerChange(renamed));
  const { languages: _languages, ...unlisted } = renamed;
  const withFile = (patch: object) => ({ ...renamed, files: [renamed.files[0], { ...renamed.files[1], ...patch }] });
  for (const invalid of [withFile({ language: 3 }), withFile({ language: -1 }), withFile({ language: 1.5 }), withFile({ language: '1' }),
    withFile({ previousLanguage: 3 }), withFile({ previousLanguage: null }), unlisted, { ...renamed, languages: 'typescript' },
    { ...renamed, languages: [...renamed.languages!, { id: '', analysed: true }] }, { ...renamed, languages: [...renamed.languages!, { id: 'c' }] },
    { ...renamed, languages: [...renamed.languages!, 'c'] }]) {
    assert.equal(validViewerChange(invalid), false, JSON.stringify(invalid));
  }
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

test('the review lists every note under the quality facts, the head\'s unmeasured ones first and the unmapped coverage last, each with its path', () => {
  resetDom('http://localhost/');
  const withNotes = { ...result.review,
    unmeasured: [{ message: 'Head lacks complexity', path: 'src/a.ts' }], notes: [{ message: 'Base is a merge commit' }],
    coverage: { ...result.review.coverage, unmapped: [{ path: 'gen/b.ts', reason: 'No source map' }] } };
  const page = changeView({ ...result, review: withNotes as ViewerChange['review'] });
  assert.deepEqual([...page.querySelectorAll('.change-notes li')].map(item => item.textContent),
    ['Head lacks complexity · src/a.ts', 'Base is a merge commit', 'No source map · gen/b.ts']);
  const none = changeView(result);
  assert.equal(none.querySelector('.change-notes'), null);
});

async function opened(t: TestContext, reply: (url: string) => Response) {
  resetDom('http://localhost/');
  loadShell();
  const load = t.mock.method(globalThis, 'fetch', async (url: string) => reply(url));
  const done = showChange();
  assert.equal(document.getElementById('message')?.textContent, 'Loading change…');
  await done;
  return { load, main: document.getElementById('main')!, message: document.getElementById('message')! };
}

test('the change page replaces the navigation with the review read from the summary, and its sources come from the summary locator', async t => {
  useSources(undefined);
  const summary = { schema: summarySchema, commits: [], change: result, sources: { provider: 'local', url: './sources/{revision}/{path}' } };
  const { load, main } = await opened(t, url => url === './summary.json' ? new Response(JSON.stringify(summary)) : new Response('one\ntwo\nthree\n'));
  assert.equal(load.mock.calls[0]?.arguments[0], './summary.json');
  assert.equal(document.getElementById('navigation')?.hidden, true);
  assert.equal(document.querySelector('.brand')?.getAttribute('href'), '#changes');
  assert.equal(history.scrollRestoration, 'manual');
  assert.equal(main.querySelector('.change-verdict')?.textContent, 'Failed');
  t.mock.method(window, 'scrollTo', (_options: ScrollToOptions) => undefined);
  location.hash = main.querySelector('.change-issue-group a')!.getAttribute('href')!;
  window.dispatchEvent(new Event('hashchange'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([...main.querySelectorAll('.src-changed')].map(line => line.id), ['L2']);
});

test('a change report that cannot be read, is not a summary or holds an invalid change is answered with one notice', async t => {
  const broken = { ...result, review: { ...result.review, changedFiles: 5 } };
  const replies: [string, (url: string) => Response][] = [
    ['missing', () => new Response('', { status: 404 })],
    ['not json', () => new Response('<html>')],
    ['no change', () => new Response(JSON.stringify({ schema: summarySchema, commits: [] }))],
    ['invalid change', () => new Response(JSON.stringify({ schema: summarySchema, commits: [], change: broken }))],
  ];
  for (const [name, reply] of replies) {
    const { main } = await opened(t, reply);
    assert.equal(main.textContent, 'Could not load the change report.', name);
    assert.equal(main.querySelector('p')?.getAttribute('role'), 'status', name);
  }
});
