import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { reportSchema } from '@repometry/core/internal/model/report.js';
import type { Report } from '@repometry/core/internal/model/report.js';
import { loadConfig } from '../../main/ts/cli/config.js';
import { LocalReportStore } from '../../main/ts/report/json/store/local-store.js';
import { analyzeCommits, historyChunks, isSaved } from '../../main/ts/cli/range-jobs.js';
import { analysisProfile } from '../../main/ts/compose/analysis-report.js';
import { packJson } from '../../main/ts/report/json/wire/compact-json.js';

const mib = 1024 * 1024;
const commits = Array.from({ length: 126 }, (_, index) => String(index));

test('range workers receive balanced contiguous chunks of at least 25 commits', () => {
  const chunks = historyChunks(commits, 16, 16_384 * mib);
  assert.deepEqual(chunks.map(chunk => chunk.length), [26, 25, 25, 25, 25]);
  assert.deepEqual(chunks.flat(), commits);
  assert.deepEqual(historyChunks(commits.slice(0, 49), 16, 16_384 * mib).map(chunk => chunk.length), [49]);
  assert.deepEqual(historyChunks([], 16, 16_384 * mib), []);
});

test('available memory and an explicit serial request cap worker count', () => {
  assert.deepEqual(historyChunks(commits, 16, 1100 * mib).map(chunk => chunk.length), [63, 63]);
  assert.deepEqual(historyChunks(commits, 16, 0), [commits]);
  assert.deepEqual(historyChunks(commits, 1, 16_384 * mib), [commits]);
});


const revisions = Array.from({ length: 50 }, (_, index) => index.toString(16).padStart(40, '0'));

async function rangeFixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'repometry-range-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const configuration = { value: {}, root, file: undefined };
  const config = await loadConfig(configuration.value, root, undefined);
  const inspection = { directory: join(root, 'missing-repository'), output: join(root, 'reports'), exclude: [] };
  t.mock.method(process.stderr, 'write', () => true);
  return { inspection, config, configuration, skipSaved: false, concurrency: 1 };
}

test('a saved report is skipped and the summary remains available when a pending revision fails', async t => {
  const options = await rangeFixture(t);
  const { output } = options.inspection;
  const saved = revisions[0]!, pending = revisions[1]!, outdated = revisions[2]!;
  const store = new LocalReportStore(output);
  const report = (id: string, profile: string): Report => ({ schema: reportSchema, subject: { kind: 'commit', id },
    generatedAt: '2026-11-30T00:00:00.000Z', status: 'complete', appliedConfig: { profile },
    definitions: {}, scope: { files: 0, parsed: 0 }, measurements: [], diagnostics: [] });
  await store.save(report(saved, analysisProfile));
  // An inspection from a Repometry with another analysis profile is inspected again.
  await store.save(report(outdated, 'repository/v1'));
  await rm(join(output, 'summary.json'));
  assert.equal(await isSaved(output, saved), true);
  assert.equal(await isSaved(output, pending), false);
  assert.equal(await isSaved(output, outdated), false);

  const result = await analyzeCommits([saved, pending, outdated], { ...options, skipSaved: true });
  assert.deepEqual(result.skipped, [saved]);
  assert.deepEqual(result.failed.map(row => row.commit), [pending, outdated]);
  assert.equal(result.interrupted, false);
  assert.match(await readFile(join(output, 'summary.json'), 'utf8'), new RegExp(saved));
});

test('skip-saved preserves older inspections with imports in both current and legacy stores', async t => {
  const options = await rangeFixture(t);
  const { output } = options.inspection;
  const store = new LocalReportStore(output);
  const importedConfigs = [{ coverage: { inputDigest: 'lcov' } }, { findingImports: [{ format: 'sarif' }] },
    { licenseImports: ['spdx'] }, { coverage: { inputDigest: 'legacy-lcov' } }, { findingImports: [{ format: 'sarif' }] }];
  const commits = revisions.slice(0, importedConfigs.length);
  for (const [index, id] of commits.entries()) {
    const report: Report = { schema: reportSchema, subject: { kind: 'commit', id },
      generatedAt: '2026-11-30T00:00:00.000Z', status: 'complete',
      appliedConfig: { profile: 'repository/v3', ...importedConfigs[index] },
      definitions: {}, scope: { files: 0, parsed: 0 }, measurements: [], diagnostics: [] };
    await store.save(report);
    if (index >= 3) {
      const stored = index === 3 ? packJson(report) : report;
      await writeFile(join(output, 'commits', id, 'report.json'), JSON.stringify(stored));
      assert.equal(await store.savedProfile(id), undefined);
    }
    assert.equal(await isSaved(output, id), true);
  }
  const result = await analyzeCommits(commits, { ...options, skipSaved: true });
  assert.deepEqual(result.skipped, commits);
  assert.deepEqual(result.failed, []);
  const reports = await store.list();
  for (const [index, report] of reports.entries()) {
    assert.deepEqual(report.appliedConfig, { profile: 'repository/v3', ...importedConfigs[index] });
  }
});

test('only regular report files count as saved', async t => {
  const { inspection: { output } } = await rangeFixture(t);
  const directory = revisions[0]!, file = revisions[1]!;
  await mkdir(join(output, 'commits', directory, 'report.json'), { recursive: true });
  await writeFile(join(output, 'commits', file), '');
  assert.equal(await isSaved(output, directory), false);
  assert.equal(await isSaved(output, file), false);
  await assert.rejects(isSaved(output, '\0'), { code: 'ERR_INVALID_ARG_VALUE' });
});

test('parallel workers report each failed revision in input order', async t => {
  const options = await rangeFixture(t);
  t.mock.method(process, 'availableMemory', () => 2048 * mib);
  const result = await analyzeCommits(revisions, { ...options, concurrency: 2 });
  assert.deepEqual(result.failed.map(row => row.commit), revisions);
  assert.ok(result.failed.every(row => row.error !== 'Range worker exited before reporting the remaining commits'));
  assert.deepEqual(result.analyzed, []);
  assert.equal(result.interrupted, false);
});

test('an interrupt stops pending revisions and releases the signal listener', async t => {
  const options = await rangeFixture(t);
  const listeners = process.listenerCount('SIGINT');
  const analysis = analyzeCommits(revisions, { ...options, skipSaved: true });
  process.emit('SIGINT');
  process.emit('SIGINT');
  const result = await analysis;
  assert.equal(process.listenerCount('SIGINT'), listeners);
  assert.deepEqual(result, {
    analyzed: [], partial: [], skipped: [], failed: [], interrupted: true, missingLanguagePlugins: [],
  });
});

test('a saved inspection without a plugin the config now lists is inspected again', async t => {
  const options = await rangeFixture(t);
  const { output } = options.inspection;
  const store = new LocalReportStore(output);
  const [before, withRegistry, imported] = revisions.slice(10, 13) as [string, string, string];
  const save = (id: string, extra: Record<string, unknown>) => store.save({ schema: reportSchema, subject: { kind: 'commit', id },
    generatedAt: '2026-11-30T00:00:00.000Z', status: 'complete', appliedConfig: { profile: analysisProfile, ...extra },
    definitions: {}, scope: { files: 0, parsed: 0 }, measurements: [], diagnostics: [] });
  await save(before, {});
  await save(withRegistry, { configuredPlugins: ['registry'] });
  await save(imported, { coverage: { inputDigest: 'lcov' } });
  // No plugin listed: everything saved with this profile stays.
  for (const id of [before, withRegistry, imported]) assert.equal(await isSaved(output, id, []), true, id);
  // A newly listed plugin reaches the commits saved without it; imports still keep their inspection.
  assert.equal(await isSaved(output, before, ['registry']), false);
  assert.equal(await isSaved(output, withRegistry, ['registry']), true);
  assert.equal(await isSaved(output, withRegistry, ['registry', 'advisories']), false);
  assert.equal(await isSaved(output, imported, ['registry']), true);
});
