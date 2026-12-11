import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { definitions } from '@repometry/core/internal/model/measurement.js';
import { sourceLineCounts, workingSnapshot } from '@repometry/core/internal/model/snapshot.js';
import { mapCoverage } from '@repometry/inspections/internal/coverage/coverage.js';
import { LocalReportStore } from '@repometry/report/internal/json/store/local-store.js';
import { simpleCovToLcov } from '../../main/ts/api/import/simplecov.js';
import { readInputs } from '../../main/ts/cli/imports.js';
import { defaultCli as cli } from './helpers/wasm-plugin.js';

const root = '/repository';
const file = 'lib/calculator.rb';
const fixtures = resolve('src/test/resources/coverage/simplecov');
const fixture = join(fixtures, '.resultset.json');
const context = (paths: readonly string[], repo = root) => ({
  root: repo, snapshot: workingSnapshot(paths.map(path => ({ path, bytes: Buffer.from('line\n'.repeat(12)) }))),
});
const coverage = (entries: Record<string, unknown>) => JSON.stringify({ suite: { coverage: entries } });

test('SimpleCov 1.2.0 result set merges command hits and ignores branch and null results', async () => {
  const { snapshot } = context([file]);
  const text = simpleCovToLcov(await readFile(fixture, 'utf8'), fixture, { root, snapshot });
  const result = mapCoverage({ root, text, sourceLines: sourceLineCounts(snapshot.files) });
  assert.deepEqual(result.files.get(file), new Map([[1, 1], [2, 1], [3, 2], [4, 2], [6, 1]]));
  assert.equal(result.branches.size, 0);
  assert.equal(result.gaps.size, 0);
});

test('SimpleCov resolves repository and workspace paths without guessing among ambiguous paths', () => {
  const input = context([file, 'engine/lib/calculator.rb']);
  const data = (name: string) => coverage({ [name]: { lines: [3] } });
  assert.match(simpleCovToLcov(data('/repository/' + file), fixture, input), /^SF:lib\/calculator\.rb\nDA:1,3/);
  assert.match(simpleCovToLcov(data(file), fixture, input), /^SF:lib\/calculator\.rb\nDA:1,3/);
  assert.match(simpleCovToLcov(data('C:\\build\\project\\lib\\calculator.rb'), fixture, input), /^SF:lib\/calculator\.rb\nDA:1,3/);
  const winContext = context([file], 'C:\\Repository');
  assert.match(simpleCovToLcov(data('c:\\repository\\lib\\calculator.rb'), fixture, winContext), /^SF:lib\/calculator\.rb\nDA:1,3/);
  assert.throws(() => simpleCovToLcov(data('calculator.rb'), fixture, input),
    /ambiguous source "calculator\.rb": engine\/lib\/calculator\.rb, lib\/calculator\.rb/);
  assert.throws(() => simpleCovToLcov(data('/sample/engine/' + file), fixture, input),
    /ambiguous source "\/sample\/engine\/lib\/calculator\.rb"/);
  assert.throws(() => simpleCovToLcov(data('lib/calculator.rb'), fixture, context(['a/' + file, 'b/' + file])),
    /ambiguous source "lib\/calculator\.rb"/);
});

test('SimpleCov reports unknown files, preserves uncovered lines and accepts branch-only data', () => {
  const input = context([file, 'lib/branch-only.rb']);
  const text = coverage({ [file]: [null, 0], 'lib/branch-only.rb': { branches: {} }, 'lib/missing.rb': { lines: [1] } });
  const mapped = mapCoverage({ root, text: simpleCovToLcov(text, fixture, input), sourceLines: sourceLineCounts(input.snapshot.files) });
  assert.deepEqual(mapped.files.get(file), new Map([[2, 0]]));
  assert.deepEqual(mapped.files.get('lib/branch-only.rb'), new Map());
  assert.deepEqual([...mapped.gaps.keys()], ['lib/missing.rb']);
});

test('SimpleCov rejects invalid JSON, line data and paths before building LCOV', () => {
  const input = context([file]);
  assert.throws(() => simpleCovToLcov('[]', fixture, input), /expected an object keyed by command name/);
  assert.throws(() => simpleCovToLcov('{', fixture, input), /Invalid SimpleCov report/);
  assert.throws(() => simpleCovToLcov(coverage({ [file]: { lines: null } }), fixture, input), /expected line hits/);
  for (const hits of [-1, 1.5, '1', 2 ** 53]) {
    assert.throws(() => simpleCovToLcov(coverage({ [file]: { lines: [null, hits] } }), fixture, input), /invalid hit count.*source line 2/);
  }
  assert.throws(() => simpleCovToLcov(coverage({ ['lib/one.rb\nDA:1,99']: { lines: [1] } }), fixture, input), /invalid source path/);
});

test('SimpleCov is available through the normal analyze import and stores only line coverage', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-simplecov-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, 'lib'));
  await copyFile(join(fixtures, 'calculator.rb'), join(directory, file));
  const options = ['simplecov=.resultset.json'];
  const imports = readInputs(directory, options);
  assert.deepEqual(imports.simplecov, [join(directory, '.resultset.json')]);
  await copyFile(fixture, join(directory, '.resultset.json'));

  const store = join(directory, '.repometry', 'coverage');
  const run = spawnSync(process.execPath, [cli, 'analyze', '--working-tree', '--store', store,
    '--config', JSON.stringify({ plugins: ['@repometry/language-ruby'] }), '--import', options[0]!], { cwd: directory, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const report = await new LocalReportStore(store).read(JSON.parse(run.stdout).subject);
  const metrics = new Map(report.measurements.filter(row => row.path === file).map(row => [row.definition, row.value]));
  assert.equal(metrics.get(definitions.coveredLines), 5);
  assert.equal(metrics.get(definitions.coverableLines), 5);
  assert.equal(metrics.has(definitions.coverableBranches), false);
});
