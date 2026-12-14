import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dependencyAdvisories, dependencyAdvisoryRecords } from '@repometry/core/internal/model/dependency-advisory.js';
import { definitions } from '@repometry/core/internal/model/measurement.js';
import { savedLanguageSyntax } from '@repometry/core/internal/model/saved-language-syntax.js';
import { readReport, reportSchema } from '@repometry/report/internal/json/validation/report.js';
import type { Report } from '@repometry/report/internal/json/validation/report.js';

const record = { id: 'OSV-testing', aliases: [], modified: '2026-01-01T00:00:00.000Z', summary: 'Test advisory', level: 'medium',
  reference: 'https://osv.dev/OSV-testing', affected: [] };
const checked = { source: 'osv.dev', unchecked: 0, state: 'checked', checkedAt: '2026-01-01T00:00:00.000Z',
  links: [{ source: 0, package: '1', ids: ['OSV-testing'] }] };
const product = (value: object) => [{ operation: 'fixture', value: value as never }];
const lines = { definition: definitions.lines, target: 'file', path: 'a.js', value: 1 } as const;

function report(change: Partial<Report> = {}): Report {
  return { schema: reportSchema, subject: { kind: 'commit', id: 'a'.repeat(40) }, generatedAt: '2026-01-01T00:00:00Z',
    appliedConfig: { profile: 'fixture' }, definitions: { [definitions.lines]: 'Physical lines' }, status: 'complete',
    scope: { files: 1, parsed: 1 }, diagnostics: [], measurements: [lines], ...change };
}

function withProducts(products: Record<string, object>): Partial<Report> {
  return { pluginData: { metrics: [], measured: [], rules: [],
    products: Object.fromEntries(Object.entries(products).map(([id, value]) => [id, product(value)])) } };
}

const invalid: readonly (readonly [string, Partial<Report>, string])[] = [
  ['the same measurement under its earlier and its current ID',
    { definitions: { [definitions.complexity]: 'Cyclomatic complexity', 'repometry.cyclomatic-babel/v1': 'Cyclomatic complexity' } },
    'Invalid report: the same measurement uses multiple IDs'],
  ['a measurement whose definition the report does not list', { measurements: [{ ...lines, definition: 'fixture.unknown/v1' }] },
    'Unknown measurement definition: fixture.unknown/v1'],
  ['more covered than measured', { measurements: [{ ...lines, covered: 6, total: 3, value: 2 }] }, 'Invalid report: inconsistent coverage counts'],
  ['a coverage value that is not covered over total', { measurements: [{ ...lines, covered: 1, total: 4, value: 0.5 }] },
    'Invalid report: inconsistent coverage counts'],
  ['a coverage value on nothing measured', { measurements: [{ ...lines, covered: 0, total: 0, value: 0 }] },
    'Invalid report: inconsistent coverage counts'],
  ['more parsed files than files', { scope: { files: 1, parsed: 2 } }, 'Invalid report: parsed count exceeds source count'],
  ['more recovered files than parsed files', { scope: { files: 2, parsed: 1, recovered: 2 } },
    'Invalid report: recovered count exceeds parsed count'],
  ['an advisory record that no link names',
    withProducts({ [dependencyAdvisories.id]: { ...checked, links: [] }, [dependencyAdvisoryRecords.id]: [record] }),
    'Invalid report: inconsistent advisory records'],
  ['an advisory link without its record', withProducts({ [dependencyAdvisories.id]: checked, [dependencyAdvisoryRecords.id]: [] }),
    'Invalid report: inconsistent advisory records'],
  ['an advisory record of a withdrawn advisory',
    withProducts({ [dependencyAdvisories.id]: checked, [dependencyAdvisoryRecords.id]: [{ ...record, withdrawn: true }] }),
    'Invalid report: inconsistent advisory records'],
  ['advisory records with no advisory check', withProducts({ [dependencyAdvisoryRecords.id]: [record] }),
    'Invalid report: inconsistent advisory records'],
  ['language syntax that is not a syntax', withProducts({ [savedLanguageSyntax]: { javascript: 'syntax' } }),
    'Invalid report: invalid language syntax'],
  ['LCOV line ranges that overlap', withProducts({ 'repometry.lcov-lines/v1': { 'a.js': { covered: [[1, 3], [2, 4]], uncovered: [] } } }),
    'Invalid report: LCOV line ranges must be sorted and merged'],
];

for (const [name, change, message] of invalid) {
  test(`a report with ${name} is refused with the reason`, () => {
    assert.throws(() => readReport(report(change)), { message });
  });
}

test('a report with consistent coverage counts, advisory records and scope is accepted as it is', () => {
  const consistent = report({ scope: { files: 2, parsed: 2, recovered: 1 },
    measurements: [{ ...lines, covered: 1, total: 4, value: 0.25 }, { ...lines, path: 'b.js', covered: 0, total: 0, value: null }],
    ...withProducts({ [dependencyAdvisories.id]: checked, [dependencyAdvisoryRecords.id]: [record] }) });
  assert.deepEqual(readReport(structuredClone(consistent)), consistent);
});
