import assert from 'node:assert/strict';
import { test } from 'node:test';
import { profileSettings } from '@repometry/report/internal/json/projections/inspection-details.js';
import { badges } from '@repometry/report/internal/html/site/badges.js';
import type { Grade, QualitySummary } from '@repometry/core/internal/model/quality-summary.js';
import type { PublicHistoryEntry } from '@repometry/report/internal/json/wire/public-history-model.js';

test('the applied profile is projected field by field, and malformed parts are left out', () => {
  const profile = profileSettings({
    profile: 'js-ts/v2',
    source: { extensions: ['.ts', '.js', '.mts', '.py', '.ts', 7], excludedDirectories: ['node_modules'], excludedPaths: ['.yarn/releases'] },
    maintainability: {
      structuralRules: { 'function-complexity': { limit: 15, minutesPerExcess: 10 }, broken: { limit: 'x' } },
      duplication: { minCodeLines: 12, minNodes: 50, minutesPerRepeatedLine: 2 },
      debtModel: { name: 'basic-cocomo-organic', scale: 2.4, exponent: 1.05, minutesPerPersonMonth: 9600 },
    },
    churn: { lookbackDays: 90, maxCommits: 512 },
    findingIgnore: [{ tool: 'repometry', rule: 'identical-code', path: 'a.ts', extra: 1 }],
    plugins: [{ id: 'structure', version: '1.0.0', tools: { '@babel/types': '7.29.15' } }, { id: 7 }],
  });
  assert.equal(profile?.id, 'js-ts/v2');
  assert.deepEqual(profile?.languages, [
    { plugin: 'babel-syntax', id: 'javascript', label: 'JavaScript', extensions: ['.js'], globs: [] },
    { plugin: 'babel-syntax', id: 'typescript', label: 'TypeScript', extensions: ['.ts', '.mts'], globs: [] },
  ]);
  assert.ok(profile && !Object.hasOwn(profile, 'extensions'));
  assert.deepEqual(profile?.rules, [{ plugin: 'maintainability', rule: 'function-complexity', limit: 15, minutesPerExcess: 10 }]);
  assert.deepEqual(profile?.ignore, [{ tool: 'repometry', rule: 'identical-code', path: 'a.ts' }]);
  assert.deepEqual(profile?.analyzers, [{ id: 'structure', version: '1.0.0', tools: { '@babel/types': '7.29.15' } }]);
  assert.equal(profile?.churn?.lookbackDays, 90);
  assert.equal(profileSettings(null), undefined);
});

test('a security badge grades the worst finding A to F, and is a dash without scanner counts', () => {
  const none = badges(undefined, undefined).get('security.svg')!.toString();
  assert.match(none, /aria-label="security: —"/);
  assert.match(none, /fill="#6b7684"/);
  const clear = badges(undefined, undefined, { high: 0, medium: 0, low: 0, unknown: 0 }).get('security.svg')!.toString();
  assert.match(clear, /security: A/);
  const high = badges(undefined, undefined, { high: 2, medium: 5, low: 1, unknown: 0 }).get('security.svg')!.toString();
  assert.match(high, /security: D/);
  assert.match(high, /#ec8a2c/);
  const critical = badges(undefined, undefined, { critical: 1, high: 2, medium: 0, low: 0, unknown: 0 }).get('security.svg')!.toString();
  assert.match(critical, /security: F/);
  assert.match(critical, /#db4a3f/);
  const low = badges(undefined, undefined, { high: 0, medium: 0, low: 0, unknown: 3 }).get('security.svg')!.toString();
  assert.match(low, /security: B/);
  const medium = badges(undefined, undefined, { high: 0, medium: 1, low: 4, unknown: 0 }).get('security.svg')!.toString();
  assert.match(medium, /security: C/);
  assert.match(badges(undefined, undefined).get('coverage.svg')!.toString(), /coverage: —/);
});

test('flat coverage badges floor the displayed percentage and keep their grade colour', () => {
  const svg = (covered: number, total: number) => badges({ lineCoverage: { covered, total } } as PublicHistoryEntry,
    undefined).get('coverage.svg')!.toString();
  assert.match(svg(657, 1000), /aria-label="coverage: 65%"/);
  assert.match(svg(29, 100), /aria-label="coverage: 29%"/);
  assert.match(svg(996, 1000), /fill="#5ec269"/);
  assert.match(svg(1, 100), /fill="#db4a3f"/);
  const fullCoverage = svg(100, 100);
  assert.match(fullCoverage, /height="20"[^>]*role="img" aria-label="coverage: 100%"/);
  assert.match(fullCoverage, /<text x="7"[^>]*font-weight="400"[^>]*>coverage<\/text>/);
  assert.match(fullCoverage, /font-weight="700" textLength="30"[^>]*>100%<\/text>/);
  assert.doesNotMatch(fullCoverage, /<path\b/);
  // Each line of text is drawn twice: its 1 px shadow, then the white letters.
  assert.equal(fullCoverage.match(/lengthAdjust="spacingAndGlyphs"/g)?.length, 4);
  assert.match(fullCoverage, /<g fill="#010101" fill-opacity="\.22">\s*<text x="7" y="15"[^>]*>coverage<\/text>/);
  assert.match(fullCoverage, /<g fill="#fff">\s*<text x="7" y="14"[^>]*>coverage<\/text>/);
});

test('the five badges can be inlined together without sharing SVG IDs', () => {
  const files = badges(undefined, undefined, { high: 0, medium: 0, low: 0, unknown: 0 });
  const ids: string[] = [];
  for (const bytes of files.values()) {
    const svg = bytes.toString();
    const localIds = [...svg.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]!);
    const references = [...new Set([...svg.matchAll(/url\(#([^)]+)\)/g)].map(match => match[1]!))];
    assert.deepEqual(references.sort(), localIds.toSorted());
    ids.push(...localIds);
  }
  assert.equal(new Set(ids).size, 15);
});

const legal = (grade: Grade) => ({ legal: { grade, checked: 3, inputs: 1, low: 0, medium: 0, high: 0, unknown: 0 } });
const quality = (extra: Partial<QualitySummary> = {}, grade: Grade | null = null) => ({
  codeLines: null, comments: null, classes: null, cognitiveComplexity: null, duplication: null,
  maintainability: grade === null ? null : { smells: 0, effortMinutes: 0, debtRatio: 0, grade },
  ...extra,
}) as QualitySummary;
const coverage = (covered: number) => ({ lineCoverage: { covered, total: 100 } }) as PublicHistoryEntry;
const clear = { high: 0, medium: 0, low: 0, unknown: 0 };

test('the legal badge shows the Legal grade in its colour, and a dash when no licences were measured', () => {
  const graded = badges(undefined, quality(legal('D'))).get('legal.svg')!.toString();
  assert.match(graded, /aria-label="legal: D"/);
  assert.match(graded, /fill="#ec8a2c"/);
  const clean = badges(undefined, quality(legal('A'))).get('legal.svg')!.toString();
  assert.match(clean, /aria-label="legal: A"/);
  for (const q of [undefined, quality()]) {
    const dash = badges(undefined, q).get('legal.svg')!.toString();
    assert.match(dash, /aria-label="legal: —"/);
    assert.match(dash, /fill="#6b7684"/);
  }
});

test('the repometry badge shows the lowest grade among the measured categories', () => {
  const svg = badges(coverage(95), quality(legal('C'), 'B'), { ...clear, high: 1 }).get('repometry.svg')!.toString();
  assert.match(svg, /aria-label="repometry: D"/);
  assert.match(svg, /fill="#ec8a2c"/);
  const best = badges(coverage(95), quality(legal('A'), 'A'), clear).get('repometry.svg')!.toString();
  assert.match(best, /aria-label="repometry: A"/);
  assert.match(badges(coverage(10), quality({}, 'A')).get('repometry.svg')!.toString(), /repometry: F/);
});

test('unmeasured categories do not count towards the repometry badge', () => {
  assert.match(badges(undefined, quality({}, 'B')).get('repometry.svg')!.toString(), /repometry: B/);
  assert.match(badges(undefined, quality(legal('A'))).get('repometry.svg')!.toString(), /repometry: A/);
  assert.match(badges(coverage(75), undefined, clear).get('repometry.svg')!.toString(), /repometry: C/);
  assert.match(badges({ lineCoverage: { covered: 0, total: 0 } } as PublicHistoryEntry, quality({}, 'B'))
    .get('repometry.svg')!.toString(), /repometry: B/);
});

test('the repometry badge is a gray dash when nothing was measured', () => {
  const svg = badges(undefined, undefined).get('repometry.svg')!.toString();
  assert.match(svg, /aria-label="repometry: —"/);
  assert.match(svg, /fill="#6b7684"/);
});

test('all five badge files are always written', () => {
  const names = ['coverage.svg', 'legal.svg', 'maintainability.svg', 'repometry.svg', 'security.svg'];
  assert.deepEqual([...badges(undefined, undefined).keys()].sort(), names);
  assert.deepEqual([...badges(coverage(90), quality(legal('A'), 'A'), clear).keys()].sort(), names);
});
