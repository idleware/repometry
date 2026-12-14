import { loadShell, resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { QualitySummary } from '@repometry/report/internal/json/wire/domain-types.js';
import type { Metrics } from '@repometry/report/internal/json/wire/file-metrics-model.js';
import { fileMetricsSchema } from '@repometry/report/internal/json/wire/file-metrics-model.js';
import type { InspectionContext } from '@repometry/report/internal/json/wire/inspection-context-model.js';
import type { InspectionDetails } from '@repometry/report/internal/json/wire/inspection-details-model.js';
import type { ComplexFunction, PublicHistoryEntry } from '@repometry/report/internal/json/wire/public-history-model.js';
import { renderLead } from '@repometry/report/internal/html/app/viewer-overview-lead.js';

const sha = 'a'.repeat(40);
const before = 'b'.repeat(40);

const entry = (at: string, extra: Partial<PublicHistoryEntry> & Record<string, unknown> = {}): PublicHistoryEntry => ({
  sha: at, generatedAt: '2026-03-01T10:00:00Z', committedAt: '2026-03-01T09:00:00Z', status: 'complete', files: 10, parsed: 10,
  lines: 1000, functions: 50, maxComplexity: null, lineCoverage: null, ...extra,
} as PublicHistoryEntry);

const quality = (extra: Partial<QualitySummary> = {}): QualitySummary => ({
  codeLines: null, comments: null, classes: null, cognitiveComplexity: null, duplication: null, maintainability: null, ...extra,
});

const maintainability = (debtRatio: number, effortMinutes: number) => ({ smells: 4, effortMinutes, debtRatio, grade: 'B' as const });

const file = (path: string, extra: Partial<Metrics> = {}): Metrics =>
  ({ path, lines: 10, functions: 1, complexity: null, lineCoverage: null, diagnosticCount: 0, ...extra });

const details = (extra: { files?: Metrics[]; functions?: ComplexFunction[]; project?: InspectionDetails['project'] } = {}): InspectionDetails => ({
  metrics: {
    schema: fileMetricsSchema, generatedAt: '2026-03-01T10:00:00Z', status: 'complete', files: extra.files ?? [], directories: [],
    unassignedDiagnostics: 0, hotspots: { complexity: [], missedLines: [] },
    languages: [{ id: 'typescript', label: 'TypeScript', color: '#3178c6', analysed: true }, { id: 'css', analysed: true }],
  } as unknown as InspectionDetails['metrics'],
  functions: extra.functions ?? [],
  diagnostics: [],
  ...extra.project ? { project: extra.project } : {},
});

const history = (bySha: Record<string, QualitySummary>, context: Record<string, InspectionContext> | null = null) => ({ quality: bySha, context });

/** The figures as a reader sees them: the label, the value, where the value leads, and the change under it. */
function figures() {
  return [...document.querySelectorAll('#lead .figure')].map(node => ({
    label: node.querySelector('dt')!.textContent,
    value: node.querySelector('.figure-value')!.textContent,
    link: node.querySelector('.figure-value a')?.getAttribute('href') ?? null,
    delta: node.querySelector('.figure-delta')!.textContent,
    direction: (node.querySelector('.figure-delta') as HTMLElement).dataset.direction,
    since: (node.querySelector('.figure-delta') as HTMLElement).title,
  }));
}

beforeEach(() => {
  resetDom();
  loadShell();
});

test('maintainability shows its four figures, each count linked to what it counts and each change since the commit before', () => {
  const selected = entry(sha, { maxComplexity: 12 });
  const previous = entry(before, { maxComplexity: 9 });
  renderLead([selected, previous], selected, history({
    [sha]: quality({ maintainability: maintainability(0.05, 90), duplication: { duplicatedLines: 10, codeLines: 100, ratio: 0.1 } }),
    [before]: quality({ maintainability: maintainability(0.04, 120), duplication: { duplicatedLines: 10, codeLines: 100, ratio: 0.1 } }),
  }), 'debt', details({ functions: [{ name: 'parse', path: 'src/parse.ts', line: 40, complexity: 12 }] }));
  const shown = figures();
  assert.deepEqual(shown.map(figure => figure.label), ['Technical debt ratio', 'Remediation time', 'Duplication', 'Peak cyclomatic']);
  assert.deepEqual(shown.map(figure => figure.value), ['5%', '1 h 30 min', '10%', '12']);
  assert.deepEqual(shown.map(figure => figure.link), [
    null,
    `#issues?sha=${sha}&category=structure,duplication`,
    `#issues?sha=${sha}&category=duplication`,
    `#metrics?sha=${sha}&dir=src&file=src%2Fparse.ts&line=40`,
  ]);
  assert.deepEqual(shown.map(figure => [figure.delta, figure.direction]),
    [['+1 pp', 'worse'], ['−30 min', 'better'], ['', 'same'], ['+3', 'worse']]);
  // A change names what it is measured from; no change shows no note.
  assert.match(shown[0]!.since, /^Since the commit of .+ \(bbbbbbb\)$/);
  assert.equal(shown[2]!.since, '');
});

test('a change in the profile between the two inspections shows the values without a change', () => {
  const selected = entry(sha, { maxComplexity: 12 });
  const previous = entry(before, { maxComplexity: 9 });
  renderLead([selected, previous], selected, history({}, { [sha]: { exclusions: null, boundary: 'changed' } }), 'debt');
  const shown = figures();
  assert.equal(shown[3]!.value, '12');
  assert.ok(shown.every(figure => figure.delta === '' && figure.direction === 'none'));
});

test('the newest inspection has nothing to compare with, and the oldest one shows no change either', () => {
  const selected = entry(sha, { maxComplexity: 12 });
  renderLead([selected], selected, history({}), 'debt');
  assert.deepEqual(figures().map(figure => figure.value), ['—', '—', '—', '12']);
  assert.ok(figures().every(figure => figure.direction === 'none'));
});

test('a change is measured from the inspection time where the commit has none, or from the previous inspection', () => {
  const selected = entry(sha, { maxComplexity: 12 });
  renderLead([selected, entry(before, { committedAt: undefined, maxComplexity: 10 })], selected, history({}), 'debt');
  assert.match(figures()[3]!.since, /^Since the inspection of .+ \(bbbbbbb\)$/);
  renderLead([selected, entry(before, { committedAt: undefined, generatedAt: 'unknown', maxComplexity: 10 })], selected, history({}), 'debt');
  assert.equal(figures()[3]!.since, 'Since the previous inspection (bbbbbbb)');
});

test('the peak complexity leads to its function only where the details name one of that complexity', () => {
  const selected = entry(sha, { maxComplexity: 12 });
  renderLead([selected], selected, history({}), 'complexity', details({ functions: [{ name: 'main', path: 'main.go', line: null, complexity: 12 }] }));
  assert.equal(figures()[0]!.link, `#metrics?sha=${sha}&file=main.go`);
  renderLead([selected], selected, history({}), 'complexity', details({ functions: [{ name: 'other', path: 'a.go', line: 3, complexity: 4 }] }));
  assert.equal(figures()[0]!.link, null);
  assert.equal(figures()[0]!.value, '12');
  renderLead([selected], selected, history({}), 'complexity');
  assert.equal(figures()[0]!.link, null);
  assert.deepEqual(figures().map(figure => figure.label), ['Peak cyclomatic', 'Functions', 'Cognitive complexity', 'Code lines']);
});

test('a count of zero leads nowhere: there is nothing to list', () => {
  const selected = entry(sha);
  renderLead([selected], selected, history({ [sha]: quality({ maintainability: maintainability(0, 0) }) }), 'debt');
  assert.equal(figures()[1]!.value, '0 min');
  assert.equal(figures()[1]!.link, null);
});

test('coverage shows the ratio and the line counts, the uncovered lines leading to the files that hold them', () => {
  const selected = entry(sha, { lineCoverage: { covered: 800, total: 1000 } });
  const previous = entry(before, { lineCoverage: { covered: 700, total: 1000 } });
  renderLead([selected, previous], selected, history({}), 'coverage');
  const shown = figures();
  assert.deepEqual(shown.map(figure => figure.label), ['Line coverage', 'Measured lines', 'Covered lines', 'Uncovered lines']);
  assert.deepEqual(shown.map(figure => figure.value), ['80%', '1,000', '800', '200']);
  assert.deepEqual(shown.map(figure => figure.link), [null, null, null, `#hotspots?sha=${sha}&rank=missedLines`]);
  assert.deepEqual(shown.map(figure => figure.direction), ['better', 'same', 'neutral', 'better']);
  assert.equal(shown[0]!.delta, '+10 pp');
});

test('an area with nothing measured says so once instead of a row of dashes', () => {
  const selected = entry(sha);
  renderLead([selected], selected, history({}), 'coverage');
  assert.equal(document.querySelectorAll('#lead .figure').length, 0);
  assert.equal(document.querySelector('#lead p.lead-empty')?.textContent, 'No coverage report for this commit.');
  renderLead([selected], selected, history({}), 'security');
  assert.equal(document.querySelector('#lead p.lead-empty')?.textContent, 'No security scanner report for this commit.');
  renderLead([selected], selected, history({}), 'legal');
  assert.match(document.querySelector('#lead p.lead-empty')!.textContent!, /^No license data for this commit\./);
  renderLead([selected], selected, history({}), 'dependencies');
  assert.match(document.querySelector('#lead p.lead-empty')!.textContent!, /^No dependency inventory for this commit\./);
  renderLead([selected], selected, history({}), 'debt');
  assert.equal(document.querySelector('#lead p.lead-empty')?.textContent, 'Not measured for this commit.');
});

test('security counts lead to the findings of their severity', () => {
  const selected = entry(sha);
  renderLead([selected], selected, history({}, { [sha]: { exclusions: null, boundary: null,
    security: { high: 2, medium: 0, low: 1, unknown: 0 } } }), 'security');
  const shown = figures();
  assert.deepEqual(shown.map(figure => figure.label), ['Security findings', 'High severity', 'Medium severity', 'Low severity']);
  assert.deepEqual(shown.map(figure => figure.value), ['3', '2', '0', '1']);
  const category = 'category=security,dependency,secret,infrastructure';
  assert.deepEqual(shown.map(figure => figure.link), [`#issues?sha=${sha}&${category}`, `#issues?sha=${sha}&${category}&level=high`, null,
    `#issues?sha=${sha}&${category}&level=low`]);
});

test('legal findings lead to the legal issues, and the license kinds are counted beside them', () => {
  const selected = entry(sha);
  renderLead([selected], selected, history({ [sha]: quality({ legal: { grade: 'C', checked: 9, inputs: 1, low: 0, medium: 2, high: 0, unknown: 0,
    licenseKinds: { osi: 6, other: 2, unknown: 1 } } }) }), 'legal');
  const shown = figures();
  assert.deepEqual(shown.map(figure => figure.label), ['Legal findings', 'OSI-approved licenses', 'Other licenses', 'Unknown licenses']);
  assert.deepEqual(shown.map(figure => figure.value), ['2', '6', '2', '1']);
  assert.equal(shown[0]!.link, `#issues?sha=${sha}&category=legal`);
  // The project's own license leads the row where the inspection named one, linked to its file.
  renderLead([selected], selected, history({ [sha]: quality({ legal: { grade: 'A', checked: 1, inputs: 1, low: 0, medium: 0, high: 0, unknown: 0 } }) }),
    'legal', details({ project: { license: 'MIT', licenseFile: 'LICENSE' } }));
  const licensed = figures();
  assert.deepEqual([licensed[0]!.label, licensed[0]!.value, licensed[0]!.link], ['Repo license', 'MIT', `#metrics?sha=${sha}&file=LICENSE`]);
  assert.equal(licensed[1]!.label, 'Legal findings');
  // A license with no file to open reads as text.
  renderLead([selected], selected, history({ [sha]: quality({ legal: { grade: 'A', checked: 1, inputs: 1, low: 0, medium: 0, high: 0, unknown: 0 } }) }),
    'legal', details({ project: { license: 'Apache-2.0' } }));
  assert.deepEqual([figures()[0]!.label, figures()[0]!.value, figures()[0]!.link], ['Repo license', 'Apache-2.0', null]);
});

test('dependencies read a direct count the lockfile did not record as not recorded, and lead to the flagged packages', () => {
  const selected = entry(sha, { dependencies: { total: 50, inputs: 1, withFindings: 2 } });
  renderLead([selected], selected, history({}), 'dependencies');
  const shown = figures();
  assert.deepEqual(shown.map(figure => figure.label), ['Dependencies', 'Direct', 'With findings']);
  assert.deepEqual(shown.map(figure => figure.value), ['50', 'Not recorded', '2']);
  assert.ok(document.querySelector('#lead .figure-unrecorded'));
  assert.deepEqual(shown.map(figure => figure.link), [null, null, `#dependencies?sha=${sha}&show=findings`]);
});

const digestFiles = [
  file('src/a.ts', { language: 0, quality: { codeLines: 300 } }),
  file('src/b.css', { language: 1, quality: { codeLines: 100 } }),
  file('package-lock.json', { quality: { codeLines: 5000 } }),
];

test('the Digest counts the history\'s commits and contributors, and leaves the project license to Legal', () => {
  const selected = entry(sha, { commitCount: 321, contributorCount: 2 });
  renderLead([selected], selected, history({ [sha]: quality({ codeLines: 400 }) }), 'code-lines', details({
    files: digestFiles, project: { description: 'A tool', keywords: ['metrics'], license: 'MIT', licenseFile: 'LICENSE' },
  }));
  const shown = figures();
  assert.deepEqual(shown.map(figure => figure.label), ['Code lines', 'Commits', 'Contributors']);
  assert.deepEqual(shown.map(figure => figure.value), ['400', '321', '2']);
  // The manifest's description and keywords are not shown: the Overview has no place for them.
  assert.equal(document.getElementById('digest-head'), null);
  assert.equal(document.body.textContent!.includes('A tool'), false);
});

test('the Digest leaves out the history counts no inspection recorded', () => {
  const selected = entry(sha);
  renderLead([selected, entry(before)], selected, history({ [sha]: quality({ codeLines: 300 }) }), 'code-lines',
    details({ files: [digestFiles[0]!], project: { license: 'Apache-2.0' } }));
  const shown = figures();
  assert.deepEqual(shown.map(figure => figure.label), ['Code lines']);
  renderLead([selected], selected, history({ [sha]: quality({ codeLines: 300 }) }), 'code-lines', details());
  assert.deepEqual(figures().map(figure => figure.label), ['Code lines']);
  renderLead([selected], selected, history({ [sha]: quality({ codeLines: 300 }) }), 'code-lines');
  assert.deepEqual(figures().map(figure => figure.label), ['Code lines']);
});

test('commits and contributors show on the Digest once any inspection in the history recorded them', () => {
  const selected = entry(sha);
  renderLead([selected, entry(before, { commitCount: 20, contributorCount: 3 })], selected, history({ [sha]: quality({ codeLines: 300 }) }), 'code-lines');
  assert.deepEqual(figures().map(figure => [figure.label, figure.value]), [['Code lines', '300'], ['Commits', '—'], ['Contributors', '—']]);
});

test('the Digest shows all lines beside code lines once any inspection in the history recorded them', () => {
  const selected = entry(sha, { allLines: 5000 });
  renderLead([selected, entry(before)], selected, history({ [sha]: quality({ codeLines: 300 }) }), 'code-lines');
  assert.deepEqual(figures().map(figure => [figure.label, figure.value]), [['Code lines', '300'], ['All lines', (5000).toLocaleString()]]);
  const older = entry(before);
  renderLead([older], older, history({ [before]: quality({ codeLines: 300 }) }), 'code-lines');
  assert.deepEqual(figures().map(figure => figure.label), ['Code lines']);
});
