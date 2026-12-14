import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { parseWord, usePluginMeasures } from '@repometry/report/internal/html/app/viewer-filter.js';
import type { Clause, FileFacts } from '@repometry/report/internal/html/app/viewer-filter.js';
import { useLanguages } from '@repometry/report/internal/html/app/viewer-languages.js';
import { suggest } from '@repometry/report/internal/html/app/viewer-suggest.js';

useLanguages({ files: [], languages: [
  { id: 'typescript', label: 'TypeScript', color: '#3178c6', analysed: true },
  { id: 'javascript', label: 'JavaScript', color: '#f1e05a', analysed: true },
] });
const entry = (path: string, language: number) => ({ path, language, lines: 10, functions: 1, complexity: null, lineCoverage: null, diagnosticCount: 0 });
const files = [entry('a.ts', 0), entry('b.ts', 0), entry('c.js', 1)];
const facts: FileFacts = { components: new Map([['a.ts', ['Core', 'Shared']], ['b.ts', ['Core']]]), findings: new Map() };
const sloc = { label: 'Source lines', read: () => 1 };
const labels = (items: ReturnType<typeof suggest>, group: string) => items.filter(item => item.group === group).map(item => item.label);

afterEach(() => usePluginMeasures([]));

test('with nothing typed, the languages come with their colours and the components with their files, the larger first', () => {
  const offered = suggest('', files, facts, []);
  assert.deepEqual(offered.filter(item => item.group !== 'Conditions'), [
    { group: 'Languages', label: 'TypeScript', detail: '2 files', clause: { kind: 'lang', value: 'TypeScript' }, color: '#3178c6' },
    { group: 'Languages', label: 'JavaScript', detail: '1 file', clause: { kind: 'lang', value: 'JavaScript' }, color: '#f1e05a' },
    { group: 'Components', label: 'Core', detail: '2 files', clause: { kind: 'component', value: 'Core' } },
    { group: 'Components', label: 'Shared', detail: '1 file', clause: { kind: 'component', value: 'Shared' } },
  ]);
});

test('typed text keeps the facets whose name contains it, and a facet already chosen is not offered again', () => {
  assert.deepEqual(labels(suggest('script', files, facts, []), 'Languages'), ['TypeScript', 'JavaScript']);
  assert.deepEqual(labels(suggest('SCRIPT', files, facts, []), 'Languages'), ['TypeScript', 'JavaScript']);
  assert.deepEqual(labels(suggest('type', files, facts, []), 'Languages'), ['TypeScript']);
  assert.deepEqual(labels(suggest('sha', files, facts, []), 'Components'), ['Shared']);
  // The facet's own key offers all its values.
  assert.deepEqual(labels(suggest('comp', files, facts, []), 'Components'), ['Core', 'Shared']);
  const chosen: Clause[] = [{ kind: 'lang', value: 'TypeScript' }, { kind: 'component', value: 'Core' }];
  assert.deepEqual(labels(suggest('', files, facts, chosen), 'Languages'), ['JavaScript']);
  assert.deepEqual(labels(suggest('', files, facts, chosen), 'Components'), ['Shared']);
});

test('another plugin\'s metric is offered once the text names its key or label, unless its condition is already chosen', () => {
  usePluginMeasures([['sloc', sloc]]);
  assert.deepEqual(suggest('', files, facts, []).filter(item => item.label.includes('above zero')), []);
  for (const typed of ['sl', 'source']) {
    const [offered] = suggest(typed, files, facts, []).filter(item => item.label.includes('above zero'));
    assert.deepEqual(offered, { group: 'Conditions', label: 'Source lines above zero', detail: 'Source lines > 0',
      clause: { kind: 'measure', measure: 'sloc', operator: '>', value: 0 } }, typed);
  }
  const chosen = suggest('source', files, facts, []).find(item => item.label.includes('above zero'))!.clause;
  assert.deepEqual(suggest('source', files, facts, [chosen]).filter(item => item.label.includes('above zero')), []);
  assert.deepEqual(suggest('unrelated', files, facts, []).filter(item => item.label.includes('above zero')), []);
});

test('a condition typed out whole is offered as itself alone, and as nothing once it is chosen', () => {
  assert.deepEqual(suggest('complexity>10', files, facts, []), [
    { group: 'Conditions', label: 'Peak cyclomatic > 10', clause: parseWord('complexity>10')! },
  ]);
  assert.deepEqual(suggest('has:findings', files, facts, []).map(item => item.label), ['Has findings']);
  assert.deepEqual(suggest('complexity>10', files, facts, [parseWord('complexity>10')!]), []);
});

test('text that reads as no condition is also offered as a path, and text of another kind is not', () => {
  assert.deepEqual(suggest('src/app', files, facts, []).filter(item => item.group === 'Path'),
    [{ group: 'Path', label: 'Path contains “src/app”', clause: { kind: 'path', value: 'src/app' } }]);
  assert.deepEqual(suggest('lang:Go', files, facts, []).filter(item => item.group === 'Path'), []);
  assert.deepEqual(suggest('  ', files, facts, []).filter(item => item.group === 'Path'), []);
});
