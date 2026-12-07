import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FileLineChange, LineChanges } from '@repometry/core/internal/model/changes.js';
import type { Finding } from '@repometry/core/internal/model/finding.js';
import type { Diagnostic, Report } from '@repometry/core/internal/model/report.js';
import { reportSchema } from '@repometry/core/internal/model/report.js';
import { diffCoverageSchema } from '@repometry/core/internal/usecases/diff-coverage.js';
import type { DiffCoverageReport } from '@repometry/core/internal/usecases/diff-coverage.js';
import { projectReview, reviewExitCode, reviewReason } from '@repometry/core/internal/usecases/review.js';
import type { ReviewInputs } from '@repometry/core/internal/usecases/review.js';
import { pullReviewMarkdown } from '../../main/ts/markdown/pull-review.js';

const baseId = 'a'.repeat(40);
const headId = 'b'.repeat(40);
const sources = { base: { line: () => 'code' }, head: { line: () => 'code' } };

function complexity(value: number, line = 10): Finding {
  return { tool: 'repometry', rule: 'function-complexity', category: 'structure', level: 'medium',
    message: `run · Cognitive complexity ${value} (limit 15)`, path: 'src/a.ts', line, endLine: line + 20, value, limit: 15,
    anchor: 'run', effortMinutes: (value - 15) * 10 };
}

function report(id: string, findings: readonly Finding[], diagnostics: readonly Diagnostic[] = []): Report {
  return { schema: reportSchema, subject: { kind: 'commit', id }, generatedAt: '2026-11-25T00:00:00.000Z', appliedConfig: {},
    definitions: {}, scope: { files: 1, parsed: 1 }, status: 'complete', measurements: [], diagnostics, findings };
}

const edit = (path: string, first = 15, last = first): FileLineChange =>
  ({ path, previous: path, added: [{ first, last }], removed: [{ first, last }], whole: false, hunks: [] });

function inputs(base: readonly Finding[], head: readonly Finding[], overrides: Partial<ReviewInputs> = {}): ReviewInputs {
  const changes: LineChanges = { files: [edit('src/a.ts')] };
  return { requestedBase: baseId, base: report(baseId, base), head: report(headId, head), changes, sources, coverage: null,
    settingsChanged: false, ...overrides };
}

function coverage(covered: number, total: number, uncovered: readonly number[] = []): NonNullable<ReviewInputs['coverage']> {
  const report: DiffCoverageReport = { schema: diffCoverageSchema, requestedBase: baseId, base: baseId, head: headId,
    generatedAt: '2026-11-25T00:00:00.000Z', appliedConfig: {}, status: 'complete', covered, total,
    percent: total === 0 ? null : covered / total * 100, files: [], gaps: [], decision: null };
  return { report, uncovered: uncovered.length ? [{ path: 'src/a.ts', lines: uncovered }] : [] };
}

test('a worsened issue fails the build with exit 3', () => {
  const review = projectReview({}, inputs([complexity(17)], [complexity(19)]));
  assert.equal(review.schema, 'urn:repometry:schema:pull-review:2');
  assert.deepEqual(review.issues.map(issue => issue.effect), ['worsened']);
  assert.deepEqual(review.issueGate, { maximum: 0, count: 1, status: 'failed' });
  assert.equal(review.verdict, 'failed');
  assert.equal(reviewExitCode(review), 3);
  assert.deepEqual(review.debt, { added: 20, removed: 0 });
});

test('touched and improved issues alone pass', () => {
  const touched = projectReview({}, inputs([complexity(31)], [complexity(31)]));
  assert.deepEqual(touched.issues.map(issue => issue.effect), ['touched']);
  assert.equal(reviewExitCode(touched), 0);
  const improved = projectReview({}, inputs([complexity(22)], [complexity(18)]));
  assert.deepEqual(improved.issues.map(issue => issue.effect), ['improved']);
  assert.equal(improved.verdict, 'passed');
  assert.equal(reviewExitCode(improved), 0);
});

test('maxNewIssues allows that many new and worsened issues', () => {
  const review = projectReview({ maxNewIssues: 1 }, inputs([], [complexity(19)]));
  assert.deepEqual(review.issueGate, { maximum: 1, count: 1, status: 'passed' });
  assert.equal(reviewExitCode(review), 0);
});

test('changed-line coverage below the minimum fails from 20 measured lines', () => {
  const failed = projectReview({}, inputs([], [], { coverage: coverage(21, 30) }));
  assert.deepEqual(failed.coverage.gate, { minimumPercent: 80, minimumLines: 20, status: 'failed' });
  assert.equal(reviewExitCode(failed), 3);
  assert.match(pullReviewMarkdown(failed), /^- Coverage: failed · 70.00% of changed lines \(21 of 30\), minimum 80%$/m);
  const small = projectReview({}, inputs([], [], { coverage: coverage(7, 10) }));
  assert.equal(small.coverage.gate?.status, 'not-applicable');
  assert.equal(reviewExitCode(small), 0);
  const custom = projectReview({ minimumPercent: 70, minimumLines: 5 }, inputs([], [], { coverage: coverage(7, 10) }));
  assert.deepEqual(custom.coverage.gate, { minimumPercent: 70, minimumLines: 5, status: 'passed' });
  const absent = projectReview({}, inputs([], []));
  assert.equal(absent.coverage.imported, false);
  assert.equal(absent.coverage.gate, null);
});

test('review leaves coverage unmeasured when the profile sets thresholds without an import', () => {
  const review = projectReview({ minimumPercent: 80, minimumLines: 20 }, inputs([], []));
  assert.equal(review.verdict, 'passed');
  assert.equal(review.coverage.imported, false);
  assert.equal(review.coverage.gate, null);
  assert.match(pullReviewMarkdown(review), /Coverage: not imported/);
});

test('an operation failing on the head only leaves the review unmeasured', () => {
  const failure: Diagnostic = { operation: 'duplication/clones', state: 'failed', message: 'Duplication failed' };
  const review = projectReview({}, inputs([], [], { head: report(headId, [], [failure]) }));
  assert.deepEqual(review.unmeasured, [{ operation: 'duplication/clones', message: 'Duplication failed' }]);
  assert.equal(review.verdict, 'unmeasured');
  assert.equal(reviewExitCode(review), 2);
});

test('a failed coverage import and host operations do not leave the review unmeasured', () => {
  const diagnostics: Diagnostic[] = [{ operation: 'lcov/import', state: 'failed', message: 'Unreadable LCOV' },
    { operation: 'git/churn', state: 'failed', message: 'No history' },
    { operation: 'lint/check', state: 'failed', message: 'Lint failed' }];
  // The coverage import is the operation whose stored record reads the host's coverage input.
  const operations = [{ key: 'lcov/import', inputs: { report: { external: 'lcov' } } }, { key: 'lint/check', inputs: { source: { external: 'file' } } }];
  const head = { ...report(headId, [], diagnostics), appliedConfig: { operations } };
  assert.deepEqual(projectReview({}, inputs([], [], { head })).unmeasured, [{ operation: 'lint/check', message: 'Lint failed' }]);
});

test('a failed operation of any other coverage plugin leaves the review unmeasured', () => {
  const diagnostics: Diagnostic[] = [{ operation: 'lcov/lines', state: 'failed', message: 'No lines' },
    { operation: 'cover2/read', state: 'failed', message: 'Unreadable report' }];
  const operations = [{ key: 'lcov/import', inputs: { report: { external: 'lcov' } } },
    { key: 'lcov/lines', inputs: { coverage: { operation: 'lcov/import' } } }, { key: 'cover2/read', inputs: { source: { external: 'file' } } }];
  const plugins = [{ id: 'lcov', kinds: ['coverage', 'import'] }, { id: 'cover2', kinds: ['coverage'] }];
  const head = { ...report(headId, [], diagnostics), appliedConfig: { plugins, operations } };
  assert.deepEqual(projectReview({}, inputs([], [], { head })).unmeasured.map(({ operation }) => operation), ['lcov/lines', 'cover2/read']);
});

test('a parse failure on a changed head file leaves the review unmeasured', () => {
  const failure: Diagnostic = { operation: 'babel-syntax/parse', state: 'failed', message: 'Unexpected token', path: 'src/a.ts' };
  const review = projectReview({}, inputs([], [], { head: report(headId, [], [failure]) }));
  assert.deepEqual(review.unmeasured, [{ operation: 'babel-syntax/parse', message: 'Unexpected token', path: 'src/a.ts' }]);
  assert.equal(reviewExitCode(review), 2);
});

test('a failure on both sides, a file over 1 MiB and churn are notes, not failures', () => {
  const both: Diagnostic = { operation: 'osv/scan', state: 'failed', message: 'Scanner failed' };
  const large: Diagnostic = { operation: 'source/claims', state: 'partial', path: 'src/a.ts',
    message: 'Plugin inspection skipped a file larger than 1 MiB' };
  const churn: Diagnostic = { operation: 'git/churn', state: 'partial', message: 'Shallow checkout' };
  const review = projectReview({}, inputs([], [], { base: report(baseId, [], [both]), head: report(headId, [], [both, large, churn]) }));
  assert.deepEqual(review.unmeasured, []);
  assert.deepEqual(review.notes, [
    { operation: 'osv/scan', message: 'Scanner failed' },
    { operation: 'source/claims', path: 'src/a.ts', message: 'Plugin inspection skipped a file larger than 1 MiB' },
  ]);
  assert.equal(reviewExitCode(review), 0);
});

test('failures on files outside the change share one note per operation', () => {
  const failures = (operation: string, ...paths: string[]): Diagnostic[] => paths.map(path => ({ operation, state: 'failed', message: 'Unexpected token', path }));
  const diagnostics = [...failures('babel-syntax/parse', 'test/a.js', 'test/b.js'), ...failures('go/parse', 'test/c.go')];
  const review = projectReview({}, inputs([], [], { base: report(baseId, [], diagnostics), head: report(headId, [], diagnostics) }));
  assert.deepEqual(review.notes, [
    { operation: 'babel-syntax/parse', message: 'Failed on 2 files outside this change' },
    { operation: 'go/parse', path: 'test/c.go', message: 'Unexpected token' },
  ]);
  assert.deepEqual(review.unmeasured, []);
});

test('an issue in an unchanged file leaves the review, and a duplicate of changed code stays', () => {
  const elsewhere = { ...complexity(19), path: 'src/b.ts' };
  const copy: Finding = { tool: 'repometry', rule: 'duplication', category: 'duplication', level: 'medium', message: 'Duplicate', anchor: 'copy',
    path: 'src/b.ts', line: 1, endLine: 9, related: [{ path: 'src/a.ts', line: 12, endLine: 20 }] };
  const review = projectReview({}, inputs([], [elsewhere, copy]));
  assert.deepEqual(review.issues.map(({ finding, effect }) => [finding.rule, finding.path, effect]), [['duplication', 'src/a.ts', 'new']]);
});

test('a settings change adds a note', () => {
  const review = projectReview({}, inputs([], [], { settingsChanged: true }));
  assert.deepEqual(review.notes, [{ message: 'This change edits the Repometry configuration, which can hide issues from this check.' }]);
});

test('uncovered changed lines are merged into ranges', () => {
  const review = projectReview({}, inputs([], [], { coverage: coverage(26, 30, [3, 4, 5, 9]) }));
  assert.deepEqual(review.coverage.uncovered, [{ path: 'src/a.ts', first: 3, last: 5 }, { path: 'src/a.ts', first: 9, last: 9 }]);
  assert.equal(review.coverage.percent, 26 / 30 * 100);
});

test('the review names its pull request and commits', () => {
  const review = projectReview({ number: 42 }, inputs([], [], { requestedBase: 'origin/main' }));
  assert.deepEqual([review.number, review.base, review.mergeBase, review.head], [42, 'origin/main', baseId, headId]);
});

test('operations blocked by a failure on the same file fold into that failure', () => {
  const failed: Diagnostic = { operation: 'babel-syntax/parse', state: 'failed', message: 'Unexpected token', path: 'src/a.ts' };
  const blocked = ['structure/size', 'structure/complexity', 'maintainability/file'].map((operation): Diagnostic =>
    ({ operation, state: 'blocked', message: 'Unavailable inputs: syntax', path: 'src/a.ts' }));
  const review = projectReview({}, inputs([], [], { head: report(headId, [], [failed, ...blocked]) }));
  assert.deepEqual(review.unmeasured, [{ operation: 'babel-syntax/parse', message: 'Unexpected token', path: 'src/a.ts' }]);
});

test('the review states its reason in one line', () => {
  assert.equal(reviewReason(projectReview({}, inputs([complexity(17)], [complexity(19)]))),
    'Review failed: 1 new or worsened issue on the changed lines, 0 allowed.');
  assert.equal(reviewReason(projectReview({}, inputs([], [], { coverage: coverage(21, 30) }))),
    'Review failed: changed-line coverage 70.00% is under the 80% minimum.');
  const failure: Diagnostic = { operation: 'babel-syntax/parse', state: 'failed', message: 'Unexpected token', path: 'src/a.ts' };
  assert.equal(reviewReason(projectReview({}, inputs([], [], { head: report(headId, [], [failure]) }))),
    'Review not measured: babel-syntax/parse on src/a.ts: Unexpected token.');
  assert.equal(reviewReason(projectReview({}, inputs([], []))), 'Review passed.');
});

test('a diagnostic with multiline fields stays on one output line', () => {
  const failure: Diagnostic = { operation: 'babel-syntax/parse', state: 'failed', message: 'Unexpected\r\n token',
    path: 'src/a\nb.ts' };
  const output = reviewReason(projectReview({}, inputs([], [], { head: report(headId, [], [failure]) })));
  assert.doesNotMatch(output, /[\r\n]/);
  assert.match(output, /src\/a b\.ts: Unexpected\s+token/);
});

test('the review counts the changed files', () => {
  assert.equal(projectReview({}, inputs([], [])).changedFiles, 1);
  assert.equal(projectReview({}, inputs([], [], { changes: { files: [] } })).changedFiles, 0);
});

function configuredReport(id: string, findings: readonly Finding[], dependencies?: Readonly<Record<string, string>>): Report {
  const base = report(id, findings);
  const packages = Object.entries(dependencies ?? {}).map(([name, version]) =>
    ({ name, version, license: 'MIT', groups: [], line: 1, endLine: 1 }));
  return { ...base, appliedConfig: { plugins: [{ id: 'maintainability', kinds: ['analysis'] }, { id: 'secrets', kinds: ['security'] },
    ...dependencies === undefined ? [] : [{ id: 'licenses', kinds: ['legal'] }]] },
  pluginData: {
    metrics: [], measured: [], rules: [{ plugin: 'maintainability', rules: [{ id: 'function-complexity', category: 'structure' }] }],
    products: dependencies === undefined ? {} : { 'repometry.license-dependencies/v2': [{ operation: 'licenses/read',
      value: [{ path: 'package-lock.json', groups: [], licenseKinds: { osi: packages.length, other: 0, unknown: 0 }, packages }] }] },
  } };
}

test('review digest reports worsening and inventory changes without changing the issue gate', () => {
  const base = configuredReport(baseId, [complexity(17)], { stable: '1.0.0', removing: '1.0.0', updating: '1.0.0' });
  const head = configuredReport(headId, [complexity(19)], { stable: '1.0.0', adding: '1.0.0', updating: '2.0.0' });
  const review = projectReview({}, inputs([], [], { base, head, coverage: coverage(0, 0) }));
  assert.equal(reviewExitCode(review), 3);
  assert.deepEqual(review.digest?.dependencies, { added: 1, removed: 1, updated: 1 });
  assert.deepEqual(pullReviewMarkdown(review).split('\n').filter(line => line.startsWith('- ')), [
    '- Maintainability: 1 worsened · debt +20 min, −0 min',
    '- Coverage: ok · no measured lines changed',
    '- Security: ok · no new findings',
    '- Legal: ok · no license changes',
    '- Dependencies: 1 added, 1 removed, 1 updated',
  ]);
  const clean = projectReview({}, inputs([], [], { base: { ...base, findings: [] }, head: { ...head, findings: [] } }));
  assert.equal(reviewExitCode(clean), 0);
});

test('review digest omits unconfigured categories and names failed measurements', () => {
  const base = configuredReport(baseId, []);
  const head = { ...configuredReport(headId, []),
    diagnostics: [{ operation: 'secrets/scan', state: 'failed' as const, message: 'The scanner did not complete.' }] };
  const review = projectReview({}, inputs([], [], { base, head, coverage: coverage(5, 7) }));
  assert.deepEqual(pullReviewMarkdown(review).split('\n').filter(line => line.startsWith('- ')), [
    '- Maintainability: ok · no new or worsened issues, debt unchanged',
    '- Coverage: ok · 71.43% of changed lines (5 of 7), minimum 80% applies from 20 measured lines',
    '- Security: not measured: secrets/scan: The scanner did not complete.',
    '- Not measured: secrets/scan: The scanner did not complete.',
  ]);
  assert.equal(reviewExitCode(review), 2);
});

test('coverage is measured when a changed line is, and files without a record stay listed', () => {
  const gaps = [{ path: 'src/a_test.go', reason: 'Changed file has no coverage record' }];
  const measured = coverage(12, 12);
  const partial = { ...measured, report: { ...measured.report, status: 'partial' as const, gaps } };
  const review = projectReview({}, inputs([], [], { base: configuredReport(baseId, []), head: configuredReport(headId, []), coverage: partial }));
  assert.equal(review.digest?.categories.coverage, true);
  assert.deepEqual(review.coverage.unmapped, gaps);
  assert.deepEqual(pullReviewMarkdown(review).split('\n').filter(line => line.startsWith('- Coverage')), [
    '- Coverage: ok · 100.00% of changed lines (12 of 12), minimum 80% applies from 20 measured lines',
    '- Coverage has no record for 1 changed file: <code>src/a_test.go</code>',
  ]);
  const none = { ...partial, report: { ...partial.report, covered: 0, total: 0, percent: null } };
  const unmeasured = projectReview({}, inputs([], [], { coverage: none }));
  assert.deepEqual(unmeasured.digest?.categories.coverage, { message: 'coverage has no record for some changed files' });
});

test('unverified dependency evidence leaves legal unmeasured only when the change touches the dependencies', () => {
  const unverified = (report: Report): Report => {
    const [product] = report.pluginData!.products['repometry.license-dependencies/v2']!;
    const [source] = product!.value as Record<string, unknown>[];
    return { ...report, pluginData: { ...report.pluginData!, products: {
      'repometry.license-dependencies/v2': [{ ...product!, value: [{ ...source, unverified: true }] }] } } };
  };
  const base = unverified(configuredReport(baseId, [], { stable: '1.0.0' }));
  const same = projectReview({}, inputs([], [], { base, head: unverified(configuredReport(headId, [], { stable: '1.0.0' })) }));
  assert.equal(same.digest?.categories.legal, true);
  const updated = projectReview({}, inputs([], [], { base, head: unverified(configuredReport(headId, [], { stable: '2.0.0' })) }));
  assert.deepEqual(updated.digest?.categories.legal, { message: 'dependency license evidence is incomplete' });
  const lockfile = projectReview({}, inputs([], [], { base, head: unverified(configuredReport(headId, [], { stable: '1.0.0' })),
    changes: { files: [edit('package-lock.json')] } }));
  assert.deepEqual(lockfile.digest?.categories.legal, { message: 'dependency license evidence is incomplete' });
});
