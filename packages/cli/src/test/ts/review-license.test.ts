import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { FindingIgnoreRule } from '@repometry/core/internal/model/ignore-rule.js';
import { projectReview } from '@repometry/core/internal/usecases/review.js';
import { inspect } from '../../main/ts/compose/inspect.js';
import { withLicenseChanges } from '@repometry/inspections/internal/legal/review-license.js';
import { pullReviewMarkdown } from '@repometry/report/internal/markdown/pull-review.js';

const lockfile = 'package-lock.json';

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-review-license-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return async (packages: Record<string, unknown>, ignore?: readonly FindingIgnoreRule[], path = lockfile) => {
    if (path !== lockfile) await rm(join(directory, lockfile), { force: true });
    await writeFile(join(directory, path), JSON.stringify({ lockfileVersion: 3, packages }, null, 2));
    return inspect({ directory, output: join(directory, '.repometry'), source: { workingTree: true }, ignore });
  };
}

const diff = (path = lockfile, previous = lockfile) => ({
  files: [{ path, previous, added: [{ first: 1, last: 500 }], removed: [{ first: 1, last: 500 }], whole: false, hunks: [] }],
});

test('a permitted dependency license change appears only in review and names both declarations', async t => {
  const scan = await fixture(t);
  const base = await scan({ 'node_modules/dep': { version: '1.0.0', license: 'MIT' } });
  const head = await scan({ 'node_modules/dep': { version: '2.0.0', license: 'ISC' },
    'node_modules/new': { version: '1.0.0', license: 'MIT' } });
  assert.ok(!head.findings?.some(item => item.rule === 'license-changed'));
  assert.ok(!head.pluginData?.rules.some(plugin => plugin.rules.some(rule => rule.id === 'license-changed')));
  const changes = diff();
  const reviewed = withLicenseChanges(base, head, changes);
  const sources = { base: { line: () => undefined }, head: { line: () => undefined } };
  const review = projectReview({}, { requestedBase: 'base', base, head: reviewed, changes, sources, settingsChanged: false, coverage: null });
  assert.deepEqual(review.issues.map(({ effect, finding }) => [effect, finding.rule, finding.level, finding.anchor, finding.message]), [
    ['new', 'license-changed', 'low', 'dep', 'dep@2.0.0 changed its declared license from "MIT" to "ISC".'],
  ]);
  assert.equal(review.issueGate.count, 1);
  assert.deepEqual(review.digest?.licenseChanges, [{ name: 'dep', before: 'MIT', after: 'ISC' }]);
  assert.match(pullReviewMarkdown(review), /^- Legal: 1 new · <code>dep<\/code> MIT → ISC$/m);
  assert.equal(withLicenseChanges(base, head, { files: [] }), head);
});

test('review respects an ignore rule and skips declaration formatting changes', async t => {
  const scan = await fixture(t);
  const base = await scan({ 'node_modules/dep': { license: 'MIT OR ISC' } });
  const formatted = await scan({ 'node_modules/dep': { license: 'mit  OR   isc' } });
  assert.equal(withLicenseChanges(base, formatted, diff()), formatted);

  const ignored = await scan({ 'node_modules/dep': { license: 'CC0-1.0' } },
    [{ plugin: 'licenses', check: 'license-changed', reason: 'Approved license change' }]);
  assert.equal(withLicenseChanges(base, ignored, diff()), ignored);
});

test('a renamed npm lockfile keeps dependency continuity and ambiguous copies are skipped', async t => {
  const scan = await fixture(t);
  const base = await scan({
    'node_modules/dep': { version: '1.0.0', license: 'MIT' },
    'node_modules/other/node_modules/dep': { version: '2.0.0', license: 'MIT' },
    'node_modules/additional/node_modules/dep': { version: '2.0.0', license: 'ISC' },
  });
  const renamed = 'npm-shrinkwrap.json';
  const head = await scan({
    'node_modules/dep': { version: '1.0.0', license: 'ISC' },
    'node_modules/other/node_modules/dep': { version: '2.0.0', license: 'MIT' },
    'node_modules/additional/node_modules/dep': { version: '2.0.0', license: 'MIT' },
  }, undefined, renamed);
  const findings = withLicenseChanges(base, head, diff(renamed)).findings?.filter(item => item.rule === 'license-changed');
  assert.deepEqual(findings?.map(({ path, message }) => [path, message]),
    [[renamed, 'dep@1.0.0 changed its declared license from "MIT" to "ISC".']]);
  const sources = { base: { line: () => undefined }, head: { line: () => undefined } };
  const review = projectReview({}, { requestedBase: 'base', base, head, changes: diff(renamed), sources, settingsChanged: false, coverage: null });
  assert.deepEqual(review.digest?.dependencies, { added: 0, removed: 0, updated: 0 });
});
