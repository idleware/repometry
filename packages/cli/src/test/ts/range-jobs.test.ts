import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { reportSchema } from '@repometry/core/internal/model/report.js';
import type { Report } from '@repometry/core/internal/model/report.js';
import { loadConfig } from '../../main/ts/cli/config.js';
import { LocalReportStore } from '@repometry/report/internal/json/store/local-store.js';
import { analyzeCommits, fitsAnotherWorker, RangePlan, ThreadShares } from '../../main/ts/cli/range-jobs.js';
import { analysisProfile } from '@repometry/core/internal/usecases/analysis/analysis-report.js';
import { inspectionKey, inspectionProfileKey } from '../../main/ts/compose/inspection-key.js';
import { savedCommitConfig } from '../../main/ts/cli/range-inspection.js';
import { savedImports } from '../../main/ts/compose/saved-imports.js';
import { registeredPlugin } from '@repometry/core/internal/usecases/analysis/registered-plugin.js';
import { packJson } from '@repometry/report/internal/json/wire/compact-json.js';

const mib = 1024 * 1024;
const gib = 1024 * mib;

test('another worker fits only while every running worker can still reach the largest peak, with a quarter more to spare', () => {
  assert.equal(fitsAnotherWorker([], 64 * gib), false);
  assert.equal(fitsAnotherWorker([{ peak: 0, current: 0 }], 64 * gib), false);
  assert.equal(fitsAnotherWorker([{ peak: 4 * gib, current: 3 * gib }], 6 * gib), true);
  assert.equal(fitsAnotherWorker([{ peak: 4 * gib, current: 3 * gib }], 5.9 * gib), false);
  // A worker that has not finished a commit yet may still grow to the largest peak.
  assert.equal(fitsAnotherWorker([{ peak: 4 * gib, current: 4 * gib }, { peak: 0, current: 0 }], 9 * gib), true);
  assert.equal(fitsAnotherWorker([{ peak: 4 * gib, current: 4 * gib }, { peak: 0, current: 0 }], 8.9 * gib), false);
  assert.equal(fitsAnotherWorker([{ peak: 1 * gib, current: 1 * gib }, { peak: 4 * gib, current: 2 * gib }], 10 * gib), true);
  assert.equal(fitsAnotherWorker([{ peak: 1 * gib, current: 1 * gib }, { peak: 4 * gib, current: 2 * gib }], 9.9 * gib), false);
});

test('the first worker owns the range and later workers start after a measurement with the later half of the largest share', () => {
  const plan = new RangePlan(100, 16);
  assert.equal(plan.admit(0), 0);
  // Nothing is measured yet, so nothing else starts.
  assert.equal(plan.admit(64 * gib), undefined);
  assert.equal(plan.memoryBound, false);
  assert.equal(plan.next(0), 0);
  assert.equal(plan.report(0, { peak: 100 * mib, current: 80 * mib }, 64 * gib), true);
  const started = [];
  for (let worker = plan.admit(64 * gib); worker !== undefined; worker = plan.admit(64 * gib)) started.push(worker);
  // Shares of at least 25 commits: 1..24, 25..49, 50..74 and 75..99.
  assert.deepEqual(started, [1, 2, 3]);
  assert.equal(plan.memoryBound, false);
  assert.deepEqual([0, 1, 2, 3].map(worker => plan.next(worker)), [1, 50, 75, 25]);
  const done = new Set([0, 1, 50, 75, 25]);
  for (let progress = true; progress;) {
    progress = false;
    for (const worker of [0, 1, 2, 3]) {
      const commit = plan.next(worker);
      if (commit !== undefined) {
        assert.equal(done.has(commit), false);
        done.add(commit);
        progress = true;
      }
    }
  }
  assert.equal(done.size, 100);
});

test('a worker whose share runs out takes over the later half of the largest one, so every commit is inspected once in order', () => {
  const plan = new RangePlan(60, 2);
  plan.admit(0);
  plan.next(0);
  plan.report(0, { peak: mib, current: mib }, gib);
  assert.equal(plan.admit(gib), 1);
  const shares: number[][] = [[0], []];
  // The second worker is ten times as fast as the first.
  for (let round = 0; round < 60; round++) {
    const slow = round % 10 === 0 ? plan.next(0) : undefined;
    if (slow !== undefined) shares[0]!.push(slow);
    const fast = plan.next(1);
    if (fast !== undefined) shares[1]!.push(fast);
  }
  const all = shares.flat().sort((a, b) => a - b);
  assert.deepEqual(all, Array.from({ length: 60 }, (_, index) => index));
  // Each worker inspects ascending runs of commits; the fast one took over the rest of the slow one's share.
  assert.deepEqual(shares[0], [0, 1, 2, 3, 4, 5, 6]);
  assert.ok(shares[1]!.length > 50);
});

test('memory or the concurrency cap stops admissions', () => {
  const bound = new RangePlan(1000, 16);
  bound.admit(0);
  bound.next(0);
  bound.report(0, { peak: 4 * gib, current: 3 * gib }, 9 * gib);
  assert.equal(bound.admit(9 * gib), 1);
  // The first worker may still grow by 1 GiB and the new one by 4 GiB, so another 5 GiB worker needs 10 GiB.
  assert.equal(bound.admit(9.9 * gib), undefined);
  assert.equal(bound.memoryBound, true);
  assert.equal(bound.admit(10 * gib), 2);

  const capped = new RangePlan(1000, 2);
  capped.admit(0);
  capped.next(0);
  capped.report(0, { peak: mib, current: mib }, 64 * gib);
  assert.equal(capped.admit(64 * gib), 1);
  assert.equal(capped.admit(64 * gib), undefined);
  assert.equal(capped.memoryBound, false);
});

test('file threads of the workers\' commits never add up to more than the cores', () => {
  const shares = new ThreadShares(16);
  assert.equal(shares.take(0, 1), 16, 'a worker alone uses every core for its first commit');
  shares.release(0);
  assert.equal(shares.take(1, 2), 8);
  assert.equal(shares.take(0, 2), 8);
  assert.equal(shares.take(2, 3), 1, 'the others hold every core');
  shares.release(1);
  assert.equal(shares.take(1, 3), 5);
  assert.equal(shares.take(0, 3), 5, 'a worker\'s own earlier share does not count against it');
  shares.release(2);
  assert.equal(shares.take(2, 3), 5);
  assert.equal(shares.take(3, 17), 1, 'at least one');
});

test('a range too short for a second share runs in one worker', () => {
  const single = new RangePlan(1, 16);
  assert.equal(single.admit(0), 0);
  assert.equal(single.next(0), 0);
  assert.equal(single.report(0, { peak: mib, current: mib }, 64 * gib), true);
  assert.equal(single.next(0), undefined);
  assert.equal(single.admit(64 * gib), undefined);
  assert.deepEqual(single.exit(0, true), { lost: undefined, abandoned: [] });

  const short = new RangePlan(49, 16);
  short.admit(0);
  short.next(0);
  short.report(0, { peak: mib, current: mib }, 64 * gib);
  // 48 commits remain after the first one: a later half of 24 is too small for a new worker.
  assert.equal(short.admit(64 * gib), undefined);
  assert.equal(short.memoryBound, false);
  assert.equal(new RangePlan(0, 16).admit(0), undefined);
});

test('a worker stops early once the available memory falls below a quarter of the largest peak', () => {
  const plan = new RangePlan(200, 4);
  plan.admit(0);
  plan.next(0);
  plan.report(0, { peak: 2 * gib, current: 2 * gib }, 16 * gib);
  assert.equal(plan.admit(16 * gib), 1);
  assert.equal(plan.next(1), 100);
  assert.equal(plan.next(0), 1);
  // A worker that has used up more than it measured, or other programs, ate the spare memory.
  assert.equal(plan.report(1, { peak: 2 * gib, current: 2 * gib }, 0.5 * gib), true);
  assert.equal(plan.report(1, { peak: 2 * gib, current: 2 * gib }, 0.4 * gib), false);
  assert.equal(plan.next(1), undefined);
  assert.deepEqual(plan.exit(1, true), { lost: undefined, abandoned: [] });
  // The last worker with a share always continues, and takes over the stopped worker's commits.
  assert.equal(plan.report(0, { peak: 2 * gib, current: 2 * gib }, 0), true);
  const rest = [];
  for (let commit = plan.next(0); commit !== undefined; commit = plan.next(0)) rest.push(commit);
  const range = (from: number, to: number) => Array.from({ length: to - from }, (_, index) => from + index);
  assert.deepEqual(rest, [...range(2, 100), ...range(101, 200)]);
});

test('a worker that fails loses only its current commit while another one runs, and stops further admissions', () => {
  const plan = new RangePlan(200, 4);
  plan.admit(0);
  plan.next(0);
  plan.report(0, { peak: mib, current: mib }, 64 * gib);
  assert.equal(plan.admit(64 * gib), 1);
  assert.equal(plan.next(1), 100);
  assert.equal(plan.report(1, { peak: mib, current: mib }, 64 * gib), true);
  assert.equal(plan.next(1), 101);
  assert.deepEqual(plan.exit(1, false), { lost: 101, abandoned: [] });
  assert.equal(plan.admit(64 * gib), undefined);
  plan.report(0, { peak: mib, current: mib }, 64 * gib);
  const rest = [];
  for (let commit = plan.next(0); commit !== undefined; commit = plan.next(0)) rest.push(commit);
  // Commit 0 and 100 were reported and 101 was lost.
  assert.equal(rest.length, 200 - 3);
  assert.ok(!rest.includes(100) && !rest.includes(101));
  // When the last worker fails, the commits nobody inspected are abandoned with it.
  const last = new RangePlan(5, 4);
  last.admit(0);
  last.next(0);
  assert.deepEqual(last.exit(0, false), { lost: 0, abandoned: [1, 2, 3, 4] });
});

const revisions = Array.from({ length: 50 }, (_, index) => index.toString(16).padStart(40, '0'));

async function rangeFixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'repometry-range-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const configuration = { value: {}, root, file: undefined };
  const config = await loadConfig(configuration.value, { root });
  const inspection = { directory: join(root, 'missing-repository'), output: join(root, 'reports'), exclude: [], profileKey: inspectionProfileKey(config, []) };
  t.mock.method(process.stderr, 'write', () => true);
  return { inspection, config, configuration, concurrency: 1 };
}

test('a saved report is skipped and the summary remains available when a pending revision fails', async t => {
  const options = await rangeFixture(t);
  const { output } = options.inspection;
  const saved = revisions[0]!, pending = revisions[1]!, outdated = revisions[2]!;
  const store = new LocalReportStore(output);
  const importKey = 'external-evidence';
  const key = inspectionKey(options.inspection.profileKey, importKey);
  const report = (id: string, profile: string, inspectionKey: string): Report => ({ schema: reportSchema, subject: { kind: 'commit', id },
    generatedAt: '2026-11-30T00:00:00.000Z', status: 'complete', appliedConfig: { profile, inspectionKey, importKey },
    definitions: {}, scope: { files: 0, parsed: 0 }, measurements: [], diagnostics: [] });
  await store.save(report(saved, analysisProfile, key));
  // An inspection from a Repometry with another analysis profile is inspected again.
  await store.save(report(outdated, 'repository/v1', 'old-key'));
  await rm(join(output, 'summary.json'));

  const result = await analyzeCommits([saved, pending, outdated], { ...options, skipSaved: true });
  assert.deepEqual(result.skipped, [saved]);
  assert.deepEqual(result.failed.map(row => row.commit), [pending, outdated]);
  assert.equal(result.interrupted, false);
  assert.match(await readFile(join(output, 'summary.json'), 'utf8'), new RegExp(saved));
});

test('older reports expose their normalized imports for re-inspection in all store formats', async t => {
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
    const config = await savedCommitConfig(store, id);
    assert.deepEqual(config, { profile: 'repository/v3', ...importedConfigs[index] });
    const retained = await savedImports(store, id, config);
    assert.equal(retained?.origin, report.generatedAt);
    assert.ok(retained?.key);
    if ('coverage' in importedConfigs[index]!) assert.deepEqual(retained.coverage?.config, report.appliedConfig.coverage);
  }
});

test('only regular report files count as saved', async t => {
  const { inspection: { output } } = await rangeFixture(t);
  const directory = revisions[0]!, file = revisions[1]!;
  const store = new LocalReportStore(output);
  await mkdir(join(output, 'commits', directory, 'report.json'), { recursive: true });
  await writeFile(join(output, 'commits', file), '');
  assert.equal(await savedCommitConfig(store, directory), undefined);
  assert.equal(await savedCommitConfig(store, file), undefined);
  t.mock.method(store, 'hasReport', async () => { throw Object.assign(new Error('permission denied'), { code: 'EACCES' }); });
  await assert.rejects(savedCommitConfig(store, file), { code: 'EACCES' });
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

test('a worker that dies fails its commit and, as the last worker, the rest of the range with the reason', async t => {
  const options = await rangeFixture(t);
  const crash = join(options.configuration.root, 'crash.mjs');
  await writeFile(crash, "process.kill(process.pid, 'SIGKILL');\n");
  const configuration = { ...options.configuration, distributionModule: pathToFileURL(crash).href };
  const range = Array.from({ length: 60 }, (_, index) => index.toString(16).padStart(40, '0'));
  const result = await analyzeCommits(range, { ...options, configuration, concurrency: 2 });
  assert.deepEqual(result.failed, range.map(commit => ({ commit, error: 'Range worker exited with SIGKILL' })));
  assert.equal(result.interrupted, false);
});

/** Everything written to the mocked standard error so far. */
const written = () => (process.stderr.write as unknown as { mock: { calls: { arguments: unknown[] }[] } }).mock.calls.map(call => String(call.arguments[0]));

test('a range that holds back a second worker for memory says so once and still inspects every commit in order', async t => {
  const options = await rangeFixture(t);
  t.mock.method(process, 'availableMemory', () => 1);
  const result = await analyzeCommits(revisions, { ...options, concurrency: 2 });
  assert.deepEqual(result.failed.map(row => row.commit), revisions);
  assert.equal(written().filter(line => /^Memory holds 1 range workers: each needs up to \d+\.\d GiB, and 0\.0 GiB is available\.\n$/.test(line)).length, 1);
});

test('a second worker that finds memory exhausted stops early and its commits are inspected by the other worker', async t => {
  const options = await rangeFixture(t);
  let calls = 0;
  // Memory is plentiful until the second worker is admitted after the first reply, then none is left.
  t.mock.method(process, 'availableMemory', () => ++calls <= 5 ? 64 * gib : 1);
  const result = await analyzeCommits(revisions, { ...options, concurrency: 2 });
  assert.deepEqual(result.failed.map(row => row.commit), revisions);
  assert.ok(written().some(line => /^A range worker stops early: 0\.0 GiB is available and each worker needs up to \d+\.\d GiB\.\n$/.test(line)));
});

test('an interrupt while workers run tells them to stop, so the rest of the range is left alone', async t => {
  const options = await rangeFixture(t);
  t.mock.method(process, 'availableMemory', () => 64 * gib);
  // The worker notes every stop message it receives, next to the configuration.
  const noting = join(options.configuration.root, 'noting.mjs');
  await writeFile(noting, `import { writeFileSync } from 'node:fs';
process.on('message', message => { if (message.kind === 'stop') writeFileSync(${JSON.stringify(join(options.configuration.root, 'stopped-'))} + process.pid, ''); });
export default { bundled: [] };
`);
  const configuration = { ...options.configuration, distributionModule: pathToFileURL(noting).href };
  const listeners = process.listenerCount('SIGINT');
  const write = process.stderr.write as unknown as { mock: { mockImplementation(implementation: (chunk: string) => boolean): void } };
  write.mock.mockImplementation(chunk => {
    if (/^\[ ?1\/50\]/.test(chunk)) process.emit('SIGINT');
    return true;
  });
  const result = await analyzeCommits(revisions, { ...options, configuration, concurrency: 2 });
  assert.equal(result.interrupted, true);
  assert.ok(result.failed.length >= 1 && result.failed.length < revisions.length, String(result.failed.length));
  assert.equal(process.listenerCount('SIGINT'), listeners);
  assert.ok((await readdir(options.configuration.root)).some(name => name.startsWith('stopped-')), 'a worker received the stop message');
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
    analyzed: [], partial: [], skipped: [], failed: [], interrupted: true, missingLanguagePlugins: [], diagnostics: [],
  });
});

test('the inspection key includes exclusions, plugin identity, options and imports', async t => {
  const { config } = await rangeFixture(t);
  const plugin = { id: 'example', api: '1', version: '1', operations: [], produces: [], kinds: ['analysis'] as const };
  const registration = { use: 'example', builtIn: false, versionSource: 'manifest' };
  const withPlugin = (version: string, options: { first: number; second: number }) => ({
    ...config, plugins: [registeredPlugin({ ...plugin, version }, { ...registration, options })],
  });
  const a = withPlugin('1', { first: 1, second: 2 });
  const same = withPlugin('1', { second: 2, first: 1 });
  const key = inspectionProfileKey(a, ['test', 'vendor']);
  assert.equal(inspectionProfileKey(same, ['./vendor/', 'test', 'vendor']), key);
  assert.notEqual(inspectionProfileKey(config, ['test', 'vendor']), key);
  assert.notEqual(inspectionProfileKey(a, ['vendor']), key);
  assert.notEqual(inspectionKey(key, 'import-key'), key);
  assert.notEqual(inspectionKey(key, 'replacement-import'), inspectionKey(key, 'import-key'));
  assert.notEqual(inspectionProfileKey(withPlugin('1', { first: 0, second: 2 }), ['test', 'vendor']), key);
  assert.notEqual(inspectionProfileKey(withPlugin('2', { first: 1, second: 2 }), ['test', 'vendor']), key);
});
