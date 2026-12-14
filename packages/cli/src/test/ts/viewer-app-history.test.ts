import { loadShell, resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { InspectionAsset, InspectionDetails } from '@repometry/report/internal/json/wire/inspection-details-model.js';
import { summaryBlockSize } from '@repometry/report/internal/json/wire/viewer-summary.js';
import { localInspectionFile } from './helpers/legacy-inspection-files.js';
import type { CommitSummary, RepositorySummary } from '@repometry/report/internal/json/wire/summary-model.js';

// The app starts once on load and stays subscribed to the address, so this file starts it once per test file process
// and drives its routes in order, as the neighbouring viewer-app tests do.
const moduleUrl = import.meta.resolve('@repometry/report/internal/html/app/viewer.js');
let copies = 0;

const sha = (prefix: string, index: number) => prefix + index.toString(16).padStart(39, '0');
const detailPath = (id: string) => `inspection/${id}-${'d'.repeat(63)}${id[0]}.json`;

function commit(id: string, overrides: Partial<CommitSummary> = {}): CommitSummary {
  return {
    sha: id, generatedAt: '2026-01-10T12:00:00.000Z', status: 'complete', files: 1, parsed: 1, lines: 10, functions: 1, maxComplexity: 2,
    lineCoverage: null,
    quality: { codeLines: 10, comments: 0, classes: 0, cognitiveComplexity: 1, duplication: null, maintainability: null },
    counts: { findingCount: 0, diagnosticCount: 0, componentCount: 0, hasCoverage: false },
    detail: detailPath(id), ...overrides,
  };
}

function details(id: string): InspectionDetails {
  return {
    metrics: {
      schema: 'urn:repometry:schema:file-metrics:1', subject: { kind: 'commit', id }, generatedAt: '2026-01-10T12:00:00.000Z',
      status: 'complete', scope: { files: 1, parsed: 1 }, unassignedDiagnostics: 0,
      files: [{ path: 'src/a.ts', lines: 10, functions: 1, complexity: { sum: 2, maximum: 2, measuredFunctions: 1 }, lineCoverage: null,
        diagnosticCount: 0, quality: { codeLines: 10 } }],
      directories: [{ path: '', files: 1, lines: 10, functions: 1, complexity: { sum: 2, maximum: 2, measuredFunctions: 1 }, lineCoverage: null,
        diagnosticCount: 0, sizeMeasuredFiles: 1, coverageMeasuredFiles: 0, quality: { codeLines: 10 } }],
      hotspots: { complexity: ['src/a.ts'], missedLines: [] },
    },
    functions: [], diagnostics: [], findings: [],
  };
}

const asset = (id: string): InspectionAsset => ({ schema: 'urn:repometry:schema:viewer-inspection:1', sha: id, inspection: details(id) });

type Responses = Record<string, () => Response | Promise<Response>>;
const requested: string[] = [];

function serve(responses: Responses): void {
  globalThis.fetch = (async (input: string) => {
    requested.push(input);
    const respond = responses[input];
    return respond ? respond() : new Response('Not found', { status: 404 });
  }) as typeof fetch;
}

async function start(responses: Responses, hash = ''): Promise<void> {
  resetDom(`http://localhost/report/${hash}`);
  loadShell();
  document.querySelector('meta[name="repometry-view"]')!.setAttribute('content', 'local');
  requested.length = 0;
  serve(responses);
  await import(`${moduleUrl}?copy=${++copies}`);
  await settle();
}

const settle = () => new Promise(resolve => setTimeout(resolve, 20));
/** Waits until the page reaches a state, for five seconds at most: a fixed wait would fail on a slow machine. */
async function until(reached: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 250 && !reached(); attempt++) await settle();
}
async function go(hash: string): Promise<void> {
  location.hash = hash;
  await settle();
}
const shown = () => [...document.querySelectorAll<HTMLElement>('main > section')].filter(section => !section.hidden).map(section => section.id);
const text = (id: string) => document.getElementById(id)?.textContent ?? '';

const recent = Array.from({ length: summaryBlockSize }, (_, index) => commit(sha('a', index)));
const older = Array.from({ length: summaryBlockSize }, (_, index) => commit(sha('b', index)));
const block = `history/${'e'.repeat(64)}.json`;
const summary: RepositorySummary & { blocks: string[] } = { schema: 'urn:repometry:schema:repository-summary:1', commits: recent, blocks: [block] };

test('a commit that lives in older history waits for it, and the report shows it once the older history has loaded', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const target = older[7]!.sha;
  await start({
    './summary.json': () => Response.json(summary),
    [`./${block}`]: async () => { await gate; return Response.json({ schema: summary.schema, commits: older }); },
    [`./${detailPath(target)}`]: () => new Response(localInspectionFile(asset(target))),
  }, `#metrics?sha=${target}`);
  await until(() => text('message') === 'Loading older inspections…');
  assert.equal(text('message'), 'Loading older inspections…');
  assert.equal(document.getElementById('message')?.hidden, false);
  assert.deepEqual(shown(), []);
  release();
  await until(() => shown().includes('metrics'));
  assert.equal(document.getElementById('message')?.hidden, true);
  assert.deepEqual(shown(), ['metrics']);
  assert.match(text('metrics-content'), /src\/a\.ts/);
});

test('when the older history cannot be loaded, a commit that lives in it is reported as not loadable and the rest still works', async () => {
  await start({ './summary.json': () => Response.json(summary) }, `#metrics?sha=${older[3]!.sha}`);
  await until(() => text('message') === 'Could not load older inspections.');
  assert.equal(text('message'), 'Could not load older inspections.');
  assert.deepEqual(shown(), []);
  await go(`#overview?sha=${recent[0]!.sha}`);
  assert.equal(document.getElementById('message')?.hidden, true);
  assert.deepEqual(shown(), ['overview']);
});

test('only the selected inspection and its recent neighbours stay in memory, so an evicted one is fetched again', async () => {
  const ids = Array.from({ length: 5 }, (_, index) => sha('c', index));
  const responses: Responses = { './summary.json': () => Response.json({ ...summary, commits: ids.map(id => commit(id)), blocks: undefined }) };
  for (const id of ids) responses[`./${detailPath(id)}`] = () => new Response(localInspectionFile(asset(id)));
  await start(responses);
  const fetched = (id: string) => requested.filter(path => path === `./${detailPath(id)}`).length;
  for (const id of ids) await go(`#metrics?sha=${id}`);
  assert.deepEqual(ids.map(fetched), [1, 1, 1, 1, 1]);
  // After the fifth load the first two are gone and the last three stay.
  await go(`#metrics?sha=${ids[4]}`);
  await go(`#metrics?sha=${ids[3]}`);
  await go(`#metrics?sha=${ids[2]}`);
  assert.deepEqual(ids.map(fetched), [1, 1, 1, 1, 1]);
  await go(`#metrics?sha=${ids[0]}`);
  assert.equal(fetched(ids[0]!), 2);
  assert.match(text('metrics-content'), /src\/a\.ts/);
});
