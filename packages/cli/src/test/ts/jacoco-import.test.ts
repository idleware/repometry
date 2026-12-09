import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { definitions } from '@repometry/core/internal/model/measurement.js';
import { sourceLineCounts, workingSnapshot } from '@repometry/core/internal/model/snapshot.js';
import { mapCoverage } from '@repometry/inspections/internal/coverage/coverage.js';
import { diffCoverage } from '@repometry/inspections/internal/coverage/diff-coverage.js';
import { diffCoverageResult } from '@repometry/core/internal/model/diff-coverage.js';
import { inspectionDetails } from '@repometry/report/internal/json/projections/inspection-details.js';
import { LocalReportStore } from '@repometry/report/internal/json/store/local-store.js';
import { jacocoToLcov } from '../../main/ts/api/import/jacoco.js';
import { readCoverageFiles } from '../../main/ts/api/import/lcov-files.js';
import { readInputs } from '../../main/ts/cli/imports.js';
import { inspectionImports } from '../../main/ts/compose/inspection-key.js';
import { defaultCli as cli } from './helpers/wasm-plugin.js';

const root = '/repository';
const lines = Buffer.from('line\n'.repeat(12));
const context = (paths: readonly string[]) => ({ root, snapshot: workingSnapshot(paths.map(path => ({ path, bytes: lines }))) });
const document = (body: string) => '<?xml version="1.0"?>\n<!DOCTYPE report PUBLIC "-//JACOCO//DTD Report 1.1//EN" "report.dtd">\n<report name="Sample">' + body + '</report>';
const row = '<line nr="2" mi="0" ci="5" mb="1" cb="1"/>';

test('nested groups, empty source files and unmapped packages keep independent records', () => {
  const file = 'one/src/main/java/pkg/One.java';
  const empty = 'two/src/main/kotlin/Empty.kt';
  const paths = context([file, empty]);
  const text = jacocoToLcov(document(
    '<group name="first"><group name="nested"><package name="pkg"><sourcefile name="One.java">' + row +
    '</sourcefile></package></group></group>' +
    '<group name="second"><package name=""><sourcefile name="Empty.kt"/></package>' +
    '<package name="not/present"><sourcefile name="Missing.java">' + row + '</sourcefile></package></group>'), 'report.xml', paths);
  const mapped = mapCoverage({ root, text, sourceLines: sourceLineCounts(paths.snapshot.files) });
  assert.deepEqual(mapped.files.get(file), new Map([[2, 1]]));
  assert.deepEqual(mapped.files.get(empty), new Map());
  assert.deepEqual([...mapped.gaps.keys()], ['not/present/Missing.java']);
});

test('JaCoCo keeps distinct descriptors and merges duplicate reports for one source', () => {
  const file = 'src/pkg/Score.java';
  const method = (desc: string, line: number, covered: number) => '<method name="f" desc="' + desc + '" line="' + line +
    '"><counter type="METHOD" missed="' + (1 - covered) + '" covered="' + covered + '"/></method>';
  const group = (name: string, methods: string) => '<group name="' + name + '"><package name="pkg">' +
    '<class name="pkg/Score" sourcefilename="Score.java">' + methods + '</class>' +
    '<sourcefile name="Score.java">' + row + '</sourcefile></package></group>';
  const input = context([file]);
  const text = jacocoToLcov(document(group('a', method('(I)V', 2, 0) + method('()V', 3, 0)) +
    group('b', method('(I)V', 2, 1))), 'report.xml', input);
  const mapped = mapCoverage({ root, text, sourceLines: sourceLineCounts(input.snapshot.files) });
  assert.deepEqual(mapped.functionCalls.get(file), [[2, 1], [3, 0]]);
  assert.equal(mapped.branches.get(file)?.size, 2);
});

test('JaCoCo rejects ambiguous paths, invalid numbers and out-of-scope package paths', () => {
  const report = (name: string, data = row) => document('<package name="' + name + '"><sourcefile name="One.java">' +
    data + '</sourcefile></package>');
  assert.throws(() => jacocoToLcov(report('pkg'), 'report.xml', context(['a/pkg/One.java', 'b/pkg/One.java'])),
    /ambiguous source "pkg\/One\.java": a\/pkg\/One\.java, b\/pkg\/One\.java/);
  assert.throws(() => jacocoToLcov(report('../pkg'), 'report.xml', context([])), /at line 3: invalid package path/);
  assert.throws(() => jacocoToLcov(report('pkg', '<line nr="0"/>'), 'report.xml', context([])), /nr must be a positive integer/);
  assert.throws(() => jacocoToLcov(report('pkg', '<line nr="2" cb="999999999"/>'), 'report.xml', context([])), /too many branches/);
  assert.throws(() => jacocoToLcov('<report><package></report>', 'report.xml', context([])), /Invalid JaCoCo report/);
});

test('JaCoCo imports are repeatable and fingerprint the exact input bytes', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'repometry-jacoco-cache-'));
  try {
    const file = join(temp, 'coverage.xml');
    await writeFile(file, document('<package name="pkg"><sourcefile name="One.java">' + row + '</sourcefile></package>'));
    const request = readInputs(temp, ['jacoco=coverage.xml', 'jacoco=coverage.xml']);
    assert.deepEqual(request.jacoco, [file, file]);
    const old = await inspectionImports(temp, { jacoco: file, findingInputs: [] });
    assert.ok(old);
    await writeFile(file, document('<package name="pkg"><sourcefile name="One.java"><line nr="2" mi="5" ci="0"/></sourcefile></package>'));
    const changed = await inspectionImports(temp, { jacoco: file, findingInputs: [] });
    assert.notEqual(changed?.imports, old.imports);
    const input = context(['module/pkg/One.java']);
    assert.match((await readCoverageFiles({ jacoco: file }, input, old.readImportBytes)).text, /DA:2,1/);
    const combined = await readCoverageFiles({ jacoco: request.jacoco }, input);
    assert.equal(combined.inputDigests.length, 2);
    assert.match(combined.text, /DA:2,0/);
    await assert.rejects(() => readCoverageFiles({ jacoco: [] }, input), /at least one JaCoCo file/);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

const fixtures = [
  { generator: 'maven', file: 'service/src/main/java/example/Score.java', name: 'Score.java',
    covered: 3, lines: 5, functions: 2, functionsTotal: 3, hits: [[3, 1], [5, 1], [6, 1], [8, 0], [12, 0]],
    methods: [[3, 1], [5, 1], [12, 0]], changed: [5, 8], expectedChanged: 2 },
  { generator: 'gradle', file: 'module/src/main/kotlin/sample/Grade.kt', name: 'Grade.kt',
    covered: 2, lines: 4, functions: 1, functionsTotal: 2, hits: [[4, 1], [5, 1], [7, 0], [10, 0]],
    methods: [[4, 1], [10, 0]], changed: [4, 7], expectedChanged: 2 },
] as const;

for (const fixture of fixtures) {
  test(fixture.generator + ' JaCoCo output reaches the saved report, the viewer and changed-line coverage', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'repometry-jacoco-cli-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const fixtures = resolve('src/test/resources/coverage/jacoco', fixture.generator);
    const bytes = await readFile(join(fixtures, fixture.name));
    const xml = await readFile(join(fixtures, 'jacoco.xml'), 'utf8');
    const file = join(directory, fixture.file);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, bytes);
    await writeFile(join(directory, 'jacoco.xml'), xml);
    const args = fixture.generator === 'maven' ? ['--import', 'jacoco=jacoco.xml']
      : ['--config', JSON.stringify({ imports: ['jacoco=jacoco.xml'], plugins: ['@repometry/language-kotlin'] })];
    const store = join(directory, '.repometry', 'coverage');
    const run = spawnSync(process.execPath, [cli, 'analyze', '--working-tree', '--store', store, ...args],
      { cwd: directory, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const report = await new LocalReportStore(store).read(JSON.parse(run.stdout).subject);
    const metrics = new Map(report.measurements.filter(row => row.path === fixture.file).map(row => [row.definition, row.value]));
    for (const [id, value] of [
      [definitions.coveredLines, fixture.covered], [definitions.coverableLines, fixture.lines],
      [definitions.coveredBranches, 1], [definitions.coverableBranches, 2],
      [definitions.coveredFunctions, fixture.functions], [definitions.coverableFunctions, fixture.functionsTotal],
    ] as const) assert.equal(metrics.get(id), value, id);
    const viewer = inspectionDetails(report).lineCoverage?.[fixture.file];
    assert.deepEqual(viewer?.functionCalls, fixture.methods);
    const options = { root: directory, snapshot: workingSnapshot([{ path: fixture.file, bytes }]) };
    const text = jacocoToLcov(xml, 'jacoco.xml', options);
    const input = { root: directory, text, sourceLines: sourceLineCounts(options.snapshot.files) };
    assert.deepEqual([...mapCoverage(input).files.get(fixture.file)!], fixture.hits);
    const result = await diffCoverage.create().operations[0]!.execute({
      read: <T>(port: string) => (port === 'lcov' ? input : {
        files: new Map([[fixture.file, fixture.changed.map(line => ({ first: line, last: line }))]]), gaps: new Map(),
      }) as T,
      emitDiagnostic: assert.fail,
    });
    assert.ok(diffCoverageResult.accepts(result));
    assert.equal(result.covered, 1);
    assert.equal(result.total, fixture.expectedChanged);
  });
}
