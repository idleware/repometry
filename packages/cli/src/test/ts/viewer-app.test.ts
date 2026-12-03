import { loadShell, resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DependencyPackage } from '@repometry/report/internal/html/app/viewer-dependency-data.js';
import { encodeDependencies, partResponses } from './helpers/dependency-files.js';
import { dependenciesSchema } from '@repometry/report/internal/json/wire/inspection-details-model.js';
import type { DependencyAsset, InspectionAsset, InspectionDetails } from '@repometry/report/internal/json/wire/inspection-details-model.js';
import { localInspectionFile } from '@repometry/report/internal/json/wire/inspection-delta.js';
import type { PullReview } from '@repometry/report/internal/json/wire/pull-review-model.js';
import type { CommitSummary, RepositorySummary } from '@repometry/report/internal/json/wire/summary-model.js';

// The app starts once on load, so each case loads its own copy of the entry module. The copy that starts the app stays
// subscribed to the address, so the routes are driven through one copy, in order.
const moduleUrl = import.meta.resolve('@repometry/report/internal/html/app/viewer.js');
let copies = 0;

const newest = 'a'.repeat(40);
const older = 'b'.repeat(40);
const oldest = 'c'.repeat(40);
const dependencyPath = 'dependencies/npm.json';
const detailPath = (sha: string) => `inspection/${sha}-${'d'.repeat(63)}${sha[0]}.json`;

function commit(sha: string, overrides: Partial<CommitSummary> = {}): CommitSummary {
  return {
    sha, generatedAt: '2026-01-10T12:00:00.000Z', status: 'complete', files: 3, parsed: 3, lines: 120, functions: 6, maxComplexity: 12,
    lineCoverage: { covered: 60, total: 80 },
    quality: {
      codeLines: 100, comments: 10, classes: 1, cognitiveComplexity: 8,
      duplication: { duplicatedLines: 4, codeLines: 100, ratio: 0.04 },
      maintainability: { smells: 1, effortMinutes: 30, debtRatio: 0.02, grade: 'A' },
    },
    counts: { findingCount: 1, diagnosticCount: 1, componentCount: 0, hasCoverage: true },
    detail: detailPath(sha),
    ...overrides,
  };
}

const summary: RepositorySummary = {
  schema: 'urn:repometry:schema:repository-summary:1',
  commits: [
    commit(newest, { committedAt: '2026-01-10T12:00:00.000Z', subject: 'Add the parser', author: { name: 'Ada' } }),
    commit(older, { committedAt: '2026-01-05T12:00:00.000Z', subject: 'Second commit', lineCoverage: { covered: 40, total: 80 },
      dependencies: { total: 2, direct: 1, inputs: 1, withFindings: 0 } }),
    commit(oldest, { committedAt: '2026-01-01T12:00:00.000Z', subject: 'First commit', counts: undefined }),
  ],
  pullReviewCount: 1,
  source: { branch: 'main' },
};

function details(sha: string): InspectionDetails {
  return {
    metrics: {
      schema: 'urn:repometry:schema:file-metrics:1', subject: { kind: 'commit', id: sha }, generatedAt: '2026-01-10T12:00:00.000Z',
      status: 'complete', scope: { files: 3, parsed: 3 }, unassignedDiagnostics: 0,
      files: [
        { path: 'src/a.ts', lines: 60, functions: 4, complexity: { sum: 20, maximum: 12, measuredFunctions: 4 },
          lineCoverage: { covered: 30, total: 40 }, diagnosticCount: 0, quality: { codeLines: 50 } },
        { path: 'src/b.ts', lines: 40, functions: 2, complexity: { sum: 3, maximum: 2, measuredFunctions: 2 },
          lineCoverage: { covered: 30, total: 40 }, diagnosticCount: 0, quality: { codeLines: 35 } },
        { path: 'README.md', lines: 20, functions: null, complexity: null, lineCoverage: null, diagnosticCount: 1, quality: { codeLines: 15 } },
      ],
      directories: [
        { path: '', files: 3, lines: 120, functions: 6, complexity: { sum: 23, maximum: 12, measuredFunctions: 6 },
          lineCoverage: { covered: 60, total: 80 }, diagnosticCount: 1, sizeMeasuredFiles: 3, coverageMeasuredFiles: 2, quality: { codeLines: 100 } },
        { path: 'src', files: 2, lines: 100, functions: 6, complexity: { sum: 23, maximum: 12, measuredFunctions: 6 },
          lineCoverage: { covered: 60, total: 80 }, diagnosticCount: 0, sizeMeasuredFiles: 2, coverageMeasuredFiles: 2, quality: { codeLines: 85 } },
      ],
      hotspots: { complexity: ['src/a.ts', 'src/b.ts'], missedLines: ['src/a.ts', 'src/b.ts'] },
    },
    functions: [{ name: 'parse', path: 'src/a.ts', line: 3, complexity: 12 }],
    diagnostics: [{ operation: 'parse', state: 'failed', message: 'Could not read the file', path: 'README.md' }],
    findings: [{ tool: 'repometry', rule: 'complexity', category: 'structure', level: 'medium', message: 'Function parse is too complex',
      path: 'src/a.ts', line: 3, effortMinutes: 30 }],
  };
}

function asset(sha: string): InspectionAsset {
  const inspection = details(sha);
  return { schema: 'urn:repometry:schema:viewer-inspection:1', sha,
    inspection: sha === older ? { ...inspection, dependencyAsset: dependencyPath } : inspection };
}

const item = (name: string, extra: Partial<DependencyPackage> = {}): DependencyPackage =>
  ({ name, version: '1.0.0', licenseKind: 'osi', license: 'MIT', groups: [], line: 1, endLine: 2, ...extra });
const inventory = encodeDependencies({ schema: dependenciesSchema, inputs: [{
  path: 'package-lock.json', ecosystem: 'npm', facts: ['direct', 'license'], groups: [], licenseKinds: { osi: 2, other: 0, unknown: 0 },
  packages: [item('left-pad', { direct: true }), item('right-pad')],
}] } as unknown as DependencyAsset);

const review: PullReview = {
  schema: 'urn:repometry:schema:pull-review:1', number: 12, generatedAt: '2026-01-10T12:00:00.000Z', base: older, mergeBase: older, head: newest,
  coverage: { base: { status: 'complete', value: 50 }, head: { status: 'complete', value: 75 }, delta: 25, reason: null, gate: null },
  diff: { status: 'complete', covered: 1, total: 1, percent: 100, files: [{ path: 'src/a.ts', addedLines: 1, covered: 1, total: 1 }], gaps: [],
    excludedPaths: null, coverageInputDigest: null, uncovered: [], gate: null },
  findings: { added: [], qualityCount: 0, reason: null, gate: null },
};

type Responses = Record<string, () => Response>;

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

function shown(): string[] {
  return [...document.querySelectorAll<HTMLElement>('main > section')].filter(section => !section.hidden).map(section => section.id);
}

const text = (id: string) => document.getElementById(id)?.textContent ?? '';

// The summary read again for a commit whose details are missing names other details for the oldest commit.
let summaryReads = 0;
const moved: RepositorySummary = { ...summary, commits: summary.commits.map(entry => entry.sha === oldest
  ? { ...entry, detail: `inspection/${oldest}-${'e'.repeat(64)}.json` } : entry) };

const app: Responses = {
  './summary.json': () => Response.json(summaryReads++ === 0 ? summary : moved),
  [`./${detailPath(newest)}`]: () => new Response(localInspectionFile(asset(newest))),
  [`./${detailPath(older)}`]: () => new Response(localInspectionFile(asset(older))),
  // The oldest commit's details are missing.
  [`./${dependencyPath}`]: () => new Response(inventory.index),
  ...Object.fromEntries(partResponses(inventory)),
  './pulls.json': () => Response.json({ schema: 'urn:repometry:schema:pull-reviews:1', reviews: [review] }),
};

test('the report says when the history cannot be loaded', async () => {
  await start({});
  assert.equal(text('message'), 'Could not load inspection history.');
  assert.deepEqual(requested, ['./summary.json']);
});

test('the report says when the history has no inspections yet', async () => {
  await start({ './summary.json': () => Response.json({ ...summary, commits: [] }) });
  assert.equal(text('message'), 'No commit inspections yet.');
});

async function go(hash: string): Promise<void> {
  location.hash = hash;
  await settle();
}

const squash = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
const content = (page: string) => squash(document.getElementById(`${page}-content`)?.textContent);

test('the report walks through its pages at the newest commit and an older one', async t => {
  const reloads = t.mock.method(location, 'reload', () => undefined);
  await start(app);

  await t.test('the Overview opens first, with the newest commit picked and its counts on the tabs', () => {
    assert.equal(document.getElementById('message')?.hidden, true);
    assert.deepEqual(shown(), ['overview']);
    assert.equal(text('digest-detail'), '100 code lines');
    assert.equal(text('coverage-detail'), '75% of 80 lines');
    assert.equal(text('issues-count'), '1');
    assert.equal(text('diagnostics-count'), '1');
    assert.equal(document.querySelector<HTMLElement>('#navigation a[data-page="pulls"]')?.hidden, false, 'saved reviews show their tab');
    assert.equal(document.querySelector('#navigation a[aria-current="page"]')?.textContent, 'Overview');
    assert.equal(document.querySelector('.brand')?.getAttribute('href'), `#overview?sha=${newest}`);
    assert.equal(document.getElementById('commit-control')?.hidden, false);
    assert.equal(document.querySelector('.commit-current-text')?.textContent, 'Add the parser');
    assert.match(document.querySelector('.commit-search')?.getAttribute('aria-label') ?? '', /^Branch main, commit aaaaaaa: Add the parser\./);
    assert.deepEqual([...document.querySelectorAll('#overview-hotspot-list a')].map(link => squash(link.textContent)), ['a.tssrc12', 'b.tssrc2']);
    assert.ok(document.querySelectorAll('#overview-sunburst .fx-wedge').length > 0, 'the compact code map is drawn');
    assert.deepEqual(requested, ['./summary.json', `./${detailPath(newest)}`]);
  });

  await t.test('the skip link moves focus to the report', () => {
    document.querySelector<HTMLAnchorElement>('.skip')!.click();
    assert.equal(document.activeElement, document.getElementById('main'));
  });

  await t.test('choosing a quality area redraws the chart and names the area in the address', () => {
    document.querySelector<HTMLButtonElement>('.verdict-tab[data-metric="coverage"]')!.click();
    // The report opened with an empty address, so the area alone is added: the newest commit stays implied.
    assert.equal(location.hash, '#overview?area=coverage');
    assert.equal(text('trend-title'), 'Line coverage by commit');
    assert.equal(document.querySelector('.verdict-tab[data-metric="coverage"]')?.getAttribute('aria-selected'), 'true');
  });

  await t.test('a link to another area switches the chart to it', async () => {
    await go(`#overview?sha=${newest}&area=maintainability`);
    assert.equal(text('trend-title'), 'Technical debt ratio by commit');
    assert.equal(document.querySelector('.verdict-tab[data-metric="debt"]')?.getAttribute('aria-selected'), 'true');
  });

  await t.test('Issues lists the commit\'s findings', async () => {
    await go('#issues');
    assert.deepEqual(shown(), ['issues']);
    assert.match(content('issues'), /1 finding in 1 rule/);
    assert.match(content('issues'), /complexity/);
    assert.equal(document.querySelector('#navigation a[aria-current="page"]')?.getAttribute('href'), `#issues?sha=${newest}`);
  });

  await t.test('Diagnostics lists what failed', async () => {
    await go('#diagnostics');
    assert.deepEqual(shown(), ['diagnostics']);
    assert.match(content('diagnostics'), /Could not read the file/);
  });

  await t.test('Metrics lists the files', async () => {
    await go('#metrics');
    assert.match(content('metrics'), /README\.md/);
    assert.match(content('metrics'), /src\/a\.ts/);
  });

  await t.test('Hotspots draws the full code map and the ranking', async () => {
    await go('#hotspots');
    assert.ok(document.querySelector('#hotspots-content section[aria-label="Code map"]'));
    assert.match(content('hotspots'), /Peak cyclomatic by file/);
  });

  await t.test('Dependencies says when a commit has no dependency data', async () => {
    await go('#dependencies');
    assert.match(content('dependencies'), /^This inspection has no dependency data\./);
  });

  await t.test('Dependencies lists the packages of a commit that has them, loaded once', async () => {
    await go(`#dependencies?sha=${older}`);
    assert.match(content('dependencies'), /left-pad1\.0\.0Direct/);
    assert.match(content('dependencies'), /2 packages/);
    await go(`#issues?sha=${older}`);
    await go(`#dependencies?sha=${older}`);
    assert.match(content('dependencies'), /2 packages/);
    assert.equal(requested.filter(path => path === `./${dependencyPath}`).length, 1);
    const parts = partResponses(inventory);
    assert.equal(requested.filter(path => parts.has(path)).length, parts.size);
  });

  await t.test('the commit picker finds a commit by its subject and opens it on the same page', async () => {
    await go(`#metrics?sha=${newest}`);
    const input = document.querySelector<HTMLInputElement>('.commit-search')!;
    input.value = 'second';
    input.dispatchEvent(new Event('input'));
    assert.deepEqual([...document.querySelectorAll('.commit-options [role="option"]')].length, 1);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await settle();
    assert.equal(location.hash, `#metrics?sha=${older}`);
    assert.equal(document.querySelector('.commit-current-text')?.textContent, 'Second commit');
  });

  await t.test('Trends shows the chosen series, and changed-line coverage from the saved reviews', async () => {
    await go('#trends');
    assert.deepEqual(shown(), ['trends']);
    assert.ok(document.querySelector('#trends-content .trend-headline'));
    await go(`#trends?sha=${newest}&view=diff-coverage`);
    assert.equal(document.querySelector('#trends-content .trend-headline')?.textContent, 'Changed-line coverage');
    assert.ok(document.querySelector('#trends-content .trend-slot')?.childElementCount);
    assert.equal(requested.filter(path => path === './pulls.json').length, 1);
  });

  await t.test('Pull requests shows the saved review and hides the commit picker', async () => {
    await go('#pulls');
    assert.deepEqual(shown(), ['pulls']);
    assert.equal(document.getElementById('commit-control')?.hidden, true);
    assert.equal(document.querySelector('#pulls h2')?.textContent, 'Pull requests #12');
    assert.equal(requested.filter(path => path === './pulls.json').length, 1, 'the reviews load once');
  });

  await t.test('the Profile draws from the summary while the details load', async () => {
    await go(`#settings?sha=${oldest}`);
    assert.deepEqual(shown(), ['settings']);
    assert.match(content('settings'), /^FilesBadges/);
    assert.match(content('settings'), /\[!\[Repometry\]\(http:\/\/localhost\/report\/repometry\.svg\)\]\(http:\/\/localhost\/report\/\)/);
    assert.equal(document.getElementById('commit-control')?.hidden, false);
    assert.equal(reloads.mock.callCount(), 1, 'the oldest commit\'s details moved, so the report reloads');
  });

  await t.test('a bare commit in the address opens its Overview', async () => {
    await go(`#${older}`);
    assert.deepEqual(shown(), ['overview']);
    assert.equal(text('coverage-detail'), '50% of 80 lines');
    assert.equal(text('dependencies-detail'), '2 packages');
  });

  await t.test('a commit whose details moved reloads the report, and says the details could not load', async () => {
    await go(`#overview?sha=${oldest}`);
    assert.equal(reloads.mock.callCount(), 2);
    assert.equal(squash(text('overview-hotspot-list')), 'Could not load inspection details.');
    await go(`#metrics?sha=${oldest}`);
    assert.equal(content('metrics'), 'Could not load inspection details.');
  });
});
