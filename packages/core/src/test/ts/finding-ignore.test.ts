import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Finding } from '../../main/ts/model/finding.js';
import { normalizeFindingIgnore, partitionFindings } from '../../main/ts/model/finding-ignore.js';

const finding = (extra: Partial<Finding>): Finding => ({
  tool: 'advisories', rule: 'vulnerable-dependency', level: 'high', category: 'dependency', path: 'package-lock.json', line: 1, message: 'Affected.', ...extra,
});

test('recorded finding ignores keep their selectors and normalize their paths', () => {
  assert.deepEqual(normalizeFindingIgnore([]), []);
  assert.deepEqual(normalizeFindingIgnore([
    { tool: 'advisories', rule: 'vulnerable-dependency', path: './docs//', anchor: ['CVE-1', 'CVE-2'], reason: 'Not reachable.', category: 'security' },
    { path: ['./a/', 'a', 'b/**'] },
  ]), [
    { tool: 'advisories', rule: 'vulnerable-dependency', path: 'docs', anchor: ['CVE-1', 'CVE-2'], reason: 'Not reachable.', category: 'security' },
    { path: ['a', 'b/**'] },
  ]);
});

test('recorded finding ignores that cannot be read are errors, never an empty rule that ignores everything', () => {
  const invalid: unknown[] = [null, 'tool', ['x'], { tool: '' }, { tool: '  ' }, { tool: 'a\nb' }, { rule: 'a\0b' }, { tool: ['advisories'] }, { tool: 5 },
    { tool: 'a', unknown: 'x' }, { path: [] }, { path: ['a', ''] }, { path: ['a', 5] }, { path: 5 }, { anchor: [] }, { anchor: ['CVE-1', ' '] },
    { tool: 'a', reason: ['x'] }, { tool: 'a', category: ['security'] }];
  for (const entry of invalid) assert.throws(() => normalizeFindingIgnore([entry]), /Invalid recorded ignore entry/, JSON.stringify(entry));
  assert.throws(() => normalizeFindingIgnore({}), /must be an array/);
  assert.throws(() => normalizeFindingIgnore(undefined), /must be an array/);
});

test('a recorded finding ignore needs a known category when it names one, and at least one selector', () => {
  for (const category of ['language', 'source', 'dependency', 'Security']) {
    assert.throws(() => normalizeFindingIgnore([{ tool: 'a', category }]), /Invalid recorded ignore category/, category);
  }
  for (const category of ['maintainability', 'coverage', 'security', 'legal']) assert.deepEqual(normalizeFindingIgnore([{ category }]), [{ category }]);
  for (const entry of [{}, { reason: 'No selector.' }]) {
    assert.throws(() => normalizeFindingIgnore([entry]), /needs at least one plugin, check, path, anchor or category selector/, JSON.stringify(entry));
  }
});

test('findings go to the first ignore they match, and every selector of an ignore must match', () => {
  const advisory = finding({ anchor: 'CVE-1' });
  const lint = finding({ tool: 'oxlint', rule: 'no-unused', category: 'lint', path: 'src/a.js', anchor: undefined });
  const licence = finding({ tool: 'licenses', rule: 'denied-license', category: 'legal', path: 'package-lock.json', anchor: 'left-pad' });
  const items = [advisory, lint, licence];
  const split = (ignore: Parameters<typeof partitionFindings>[1]) => {
    const { findings, ignoredFindings } = partitionFindings(items, ignore);
    return [findings.map(item => item.tool), ignoredFindings.map(({ finding: item, matchedRule }) => [item.tool, matchedRule])];
  };
  assert.deepEqual(split([]), [['advisories', 'oxlint', 'licenses'], []]);
  assert.deepEqual(split([{ tool: 'advisories', anchor: ['CVE-2', 'CVE-1'] }, { path: 'package-lock.json' }]), [['oxlint'], [['advisories', 0], ['licenses', 1]]]);
  assert.deepEqual(split([{ tool: 'advisories', anchor: 'CVE-2' }]), [['advisories', 'oxlint', 'licenses'], []]);
  // An anchor only matches findings that have one, and a path only matches findings that have one.
  assert.deepEqual(split([{ anchor: 'CVE-1' }, { rule: 'no-unused', anchor: 'x' }]), [['oxlint', 'licenses'], [['advisories', 0]]]);
  assert.deepEqual(partitionFindings([finding({ path: undefined })], [{ path: '**' }]).findings.length, 1);
  assert.deepEqual(split([{ category: 'security' }]), [['oxlint', 'licenses'], [['advisories', 0]]]);
  assert.deepEqual(split([{ category: 'maintainability' }]), [['advisories', 'licenses'], [['oxlint', 0]]]);
  assert.deepEqual(split([{ category: 'legal', path: ['src/**', 'package-lock.json'] }]), [['advisories', 'oxlint'], [['licenses', 0]]]);
  assert.deepEqual(split([{ category: 'coverage' }]), [['advisories', 'oxlint', 'licenses'], []]);
});
