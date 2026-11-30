import { resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { ProjectEntry } from '../../main/ts/report/json/wire/project-model.js';
import type { PublicHistoryEntry } from '../../main/ts/report/json/wire/public-history-model.js';

// The projects page runs once on load, so each case imports its own copy of the module.
const moduleUrl = new URL('../../main/ts/report/html/app/viewer-projects.js', import.meta.url).href;
const pageFile = fileURLToPath(new URL('../../../../src/main/resources/viewer/projects.html', import.meta.url));
let copies = 0;

async function open(response: () => Response): Promise<void> {
  resetDom('http://localhost/projects/');
  const html = readFileSync(pageFile, 'utf8').replace(/<script\b[\s\S]*?<\/script>/g, '');
  document.body.innerHTML = /<body[^>]*>([\s\S]*)<\/body>/.exec(html)![1]!;
  const original = globalThis.fetch;
  const requested: string[] = [];
  globalThis.fetch = (async (input: string) => {
    requested.push(input);
    return response();
  }) as typeof fetch;
  try {
    await import(`${moduleUrl}?copy=${++copies}`);
  } finally {
    globalThis.fetch = original;
  }
  assert.deepEqual(requested, ['./projects.json']);
}

function inspection(sha: string, overrides: Partial<PublicHistoryEntry> = {}): PublicHistoryEntry {
  return {
    sha, generatedAt: '2026-01-10T12:00:00.000Z', status: 'complete', files: 3, parsed: 3, lines: 100, functions: 4,
    maxComplexity: 2, lineCoverage: { covered: 50, total: 100 }, ...overrides,
  };
}

const projects: ProjectEntry[] = [
  {
    name: 'beta',
    inspection: inspection('b'.repeat(40), { committedAt: '2026-01-05T12:00:00.000Z', lineCoverage: { covered: 9, total: 10 } }),
    quality: {
      codeLines: 12345, comments: 0, classes: 0, cognitiveComplexity: 0,
      duplication: { duplicatedLines: 5, codeLines: 100, ratio: 0.05 },
      maintainability: { smells: 1, effortMinutes: 30, debtRatio: 0.02, grade: 'A' },
    },
  },
  {
    name: 'alpha one',
    inspection: inspection('a'.repeat(40), { status: 'partial', lineCoverage: { covered: 1, total: 4 } }),
    quality: {
      codeLines: 500, comments: 0, classes: 0, cognitiveComplexity: 0, duplication: null,
      maintainability: { smells: 9, effortMinutes: 900, debtRatio: 0.3, grade: 'D' },
    },
  },
  { name: 'gamma', inspection: null, quality: null },
];

function names(): string[] {
  return [...document.querySelectorAll('#projects th a')].map(link => link.textContent ?? '');
}

function sortBy(value: string): void {
  const sort = document.querySelector<HTMLSelectElement>('#sort')!;
  sort.value = value;
  sort.dispatchEvent(new Event('change'));
}

function filter(text: string): void {
  const search = document.querySelector<HTMLInputElement>('#search')!;
  search.value = text;
  search.dispatchEvent(new Event('input'));
}

test('the projects page lists every project, highest technical debt first', async () => {
  await open(() => Response.json({ schema: 'urn:repometry:schema:projects:1', projects }));
  assert.equal(document.querySelector('#project-count')?.textContent, '3 of 3 projects');
  assert.deepEqual(names(), ['alpha one', 'beta', 'gamma']);
  const rows = [...document.querySelectorAll('#projects tr')];
  assert.equal(rows[0]!.querySelector('a')?.getAttribute('href'), './alpha%20one/');
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
  assert.deepEqual([...rows[0]!.children].map(cell => cell.textContent), [
    'alpha one', '30%D', '25%', '—', '500', `aaaaaaa · ${date.format(new Date('2026-01-10T12:00:00.000Z'))} · Partial`,
  ]);
  const grade = rows[0]!.querySelector<HTMLElement>('abbr.grade')!;
  assert.equal(grade.title, 'Maintainability grade');
  assert.equal(grade.dataset.grade, 'D');
  assert.deepEqual([...rows[1]!.children].map(cell => cell.textContent), [
    'beta', '2%A', '90%', '5%', '12,345', `bbbbbbb · ${date.format(new Date('2026-01-05T12:00:00.000Z'))}`,
  ]);
  assert.deepEqual([...rows[2]!.children].map(cell => cell.textContent), ['gamma', '—', '—', '—', '—', 'Not inspected']);
  assert.equal(rows[2]!.querySelector('abbr'), null);
});

test('the projects can be sorted by name, size, coverage and recent commit', async () => {
  await open(() => Response.json({ schema: 'urn:repometry:schema:projects:1', projects }));
  sortBy('name');
  assert.deepEqual(names(), ['alpha one', 'beta', 'gamma']);
  sortBy('size');
  assert.deepEqual(names(), ['beta', 'alpha one', 'gamma']);
  sortBy('coverage');
  assert.deepEqual(names(), ['alpha one', 'beta', 'gamma'], 'lowest coverage first, unmeasured last');
  sortBy('date');
  assert.deepEqual(names(), ['alpha one', 'beta', 'gamma'], 'the inspection time stands in for a missing commit time');
});

test('the filter narrows the list by name and says when nothing matches', async () => {
  await open(() => Response.json({ schema: 'urn:repometry:schema:projects:1', projects }));
  filter('  BET ');
  assert.deepEqual(names(), ['beta']);
  assert.equal(document.querySelector('#project-count')?.textContent, '1 of 3 projects');
  filter('zeta');
  assert.deepEqual(names(), []);
  assert.equal(document.querySelector('#project-count')?.textContent, 'No matching projects.');
});

test('the projects page says when the project index is missing or unreadable', async () => {
  await open(() => new Response('Not found', { status: 404 }));
  assert.equal(document.querySelector('#project-count')?.textContent, 'Could not load project reports.');
  await open(() => Response.json({ schema: 'urn:repometry:schema:other:1', projects: [] }));
  assert.equal(document.querySelector('#project-count')?.textContent, 'Could not load project reports.');
  assert.equal(document.querySelectorAll('#projects tr').length, 0);
});
