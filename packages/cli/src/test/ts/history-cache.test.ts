import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeSnapshot, withLanguageJs } from './helpers/analysis.js';
import { threadLanguages } from './helpers/thread-plugins.js';
import { selectAnalysisSources } from '@repometry/core/internal/usecases/analysis/phases.js';
import { HistoryCache } from '../../main/ts/compose/history-cache.js';
import { reusableOutcomes } from '@repometry/core/internal/usecases/analysis/history-cache.js';
import { execute } from '@repometry/core/internal/engine/execute.js';
import type { Outcome } from '@repometry/core/internal/engine/execute.js';
import { plan } from '@repometry/core/internal/engine/plan.js';
import { pluginApi } from '@repometry/core/internal/engine/plugin.js';
import type { Plugin } from '@repometry/core/internal/engine/plugin.js';
import { codeStructure, codeStructures } from '@repometry/core/internal/model/code-structure.js';
import { definitions, measurements } from '@repometry/core/internal/model/measurement.js';
import { digest, sourceFile, sourceFiles } from '@repometry/core/internal/model/snapshot.js';
import type { AnalysisInput } from '@repometry/core/internal/usecases/inspect.js';

function input(entries: Record<string, string>, excludedPaths: readonly string[] = []): AnalysisInput {
  const files = Object.entries(entries).map(([path, source]) => ({ path, bytes: Buffer.from(source) }));
  return { snapshot: { subject: { kind: 'commit', id: digest(JSON.stringify(entries)) }, files,
    blobIds: new Map(files.map(({ path, bytes }) => [path, digest(bytes)])) }, excludedOutput: null, excludedPaths };
}

test('range reuse depends on path, blob, profile and every plugin version', async () => {
  const calls: string[] = [];
  const cache = new HistoryCache();
  const plugin: Plugin = { id: 'test-file', version: '1', api: pluginApi, kinds: ['analysis'],
    claims: { extensions: ['.js'] }, produces: [{ contract: measurements.id, persistence: 'report' }],
    operations: [{ id: 'count', role: 'inspection', inputs: { file: sourceFile }, output: measurements, execute(inputs) {
      calls.push(inputs.read('file', sourceFile).path);
      return [];
    } }],
  };
  const old = input({ 'a.js': 'let x = 1;', 'b.js': 'let y = 1;' });
  const newer = input({ 'a.js': 'let x = 1;', 'c.js': 'let y = 1;' });
  await analyzeSnapshot(old, [plugin], cache);
  await analyzeSnapshot(newer, [plugin], cache);
  assert.deepEqual(calls.splice(0), ['a.js', 'b.js', 'c.js']);
  await analyzeSnapshot(input({ 'a.js': 'let x = 2;', 'c.js': 'let y = 1;' }), [plugin], cache);
  assert.deepEqual(calls.splice(0), ['a.js']);
  await analyzeSnapshot({ ...newer, excludedPaths: ['vendor/**'] }, [plugin], cache);
  assert.deepEqual(calls.splice(0), ['a.js', 'c.js']);
  await analyzeSnapshot({ ...newer, excludedPaths: ['vendor/**'] }, [{ ...plugin, version: '2' }], cache);
  assert.deepEqual(calls, ['a.js', 'c.js']);
});

test('batch reuse requires file independence and retries the full batch if the subset diagnoses a file', async () => {
  for (const fileIndependent of [true, undefined]) {
    const calls: string[][] = [];
    const cache = new HistoryCache();
    const provider: Plugin = { id: 'test-batch', version: '1', api: pluginApi, kinds: ['language'],
      claims: { extensions: ['.fixture'] }, produces: [{ contract: codeStructures.id, persistence: 'transient' }],
      operations: [{ id: 'parse', role: 'provider', scope: 'repository', fileIndependent,
        inputs: { files: sourceFiles }, output: codeStructures, execute(inputs) {
          const files = inputs.read('files', sourceFiles);
          calls.push(files.map(({ path }) => path));
          for (const { path, bytes } of files) if (bytes[0] === 33) inputs.emitDiagnostic?.(`Parse warning: ${path}`);
          return files.map(({ path }) => ({ path, lines: 1 }));
        } }],
    };
    await analyzeSnapshot(input({ 'a.fixture': 'a', 'b.fixture': 'b' }), [provider], cache);
    await analyzeSnapshot(input({ 'a.fixture': 'a', 'b.fixture': 'c' }), [provider], cache);
    const snapshot = input({ 'a.fixture': 'a', 'b.fixture': '!' });
    const result = await analyzeSnapshot(snapshot, [provider], cache);
    const uncached = await analyzeSnapshot(snapshot, [provider]);
    const paths = ['a.fixture', 'b.fixture'];
    const subset = ['b.fixture'];
    assert.deepEqual(calls, fileIndependent ? [paths, subset, subset, paths, paths] : [paths, paths, paths, paths]);
    assert.deepEqual({ ...result, generatedAt: '' }, { ...uncached, generatedAt: '' });
  }
});

test('a batch merged from saved and fresh facts that breaks the product schema is run again as a whole', async () => {
  const calls: string[][] = [];
  const cache = new HistoryCache();
  // Only one file may have a single line. Each part alone holds, the saved and fresh parts together do not.
  const schema = { type: 'array', contains: { properties: { lines: { const: 1 } }, required: ['lines'] }, minContains: 0, maxContains: 1 };
  const provider: Plugin = { id: 'test-schema', version: '1', api: pluginApi, kinds: ['language'], claims: { extensions: ['.fixture'] },
    produces: [{ contract: codeStructures.id, persistence: 'transient', schema }],
    operations: [{ id: 'parse', role: 'provider', scope: 'repository', fileIndependent: true,
      inputs: { files: sourceFiles }, output: codeStructures, execute(inputs) {
        const files = inputs.read('files', sourceFiles);
        calls.push(files.map(({ path }) => path));
        return files.map(({ path, bytes }) => ({ path, lines: bytes.length }));
      } }],
  };
  const first = await analyzeSnapshot(input({ 'a.fixture': 'x', 'b.fixture': 'yy' }), [provider], cache);
  assert.equal(first.status, 'complete');
  const snapshot = input({ 'a.fixture': 'x', 'b.fixture': 'z' });
  const result = await analyzeSnapshot(snapshot, [provider], cache);
  const uncached = await analyzeSnapshot(snapshot, [provider]);
  assert.deepEqual(calls, [['a.fixture', 'b.fixture'], ['b.fixture'], ['a.fixture', 'b.fixture'], ['a.fixture', 'b.fixture']]);
  assert.equal(result.status, 'partial');
  assert.ok(result.diagnostics.some(({ operation, message }) => operation === 'test-schema/parse' && /violates the schema/.test(message)), JSON.stringify(result.diagnostics));
  assert.deepEqual({ ...result, generatedAt: '' }, { ...uncached, generatedAt: '' });
});

test('a language provider that returns a path it was not given gets no facts and a diagnostic', async () => {
  const provider: Plugin = { id: 'test-stray', version: '1', api: pluginApi, kinds: ['language'], claims: { extensions: ['.fixture'] },
    produces: [{ contract: codeStructures.id, persistence: 'transient' }],
    operations: [{ id: 'parse', role: 'provider', scope: 'repository', inputs: { files: sourceFiles }, output: codeStructures,
      execute: inputs => [...inputs.read('files', sourceFiles).map(({ path }) => ({ path, lines: 1 })), { path: 'ghost.fixture', lines: 1 }] }],
  };
  const result = await analyzeSnapshot(input({ 'a.fixture': 'a' }), [provider]);
  assert.deepEqual(result.diagnostics.filter(({ operation }) => operation === 'test-stray/parse'),
    [{ operation: 'test-stray/parse', state: 'failed', message: 'Language provider returned a path outside its inputs' }]);
  assert.equal(result.status, 'partial');
  assert.equal(result.scope.parsed, 0);
});

test('unchanged file facts still produce fresh clone groups and coverage for each revision', async () => {
  const history = new HistoryCache();
  const body = Array.from({ length: 12 }, (_, index) => `  x = transform(x, ${index});`).join('\n');
  const source = `function copy(x) {\n${body}\n  return x;\n}\n`;
  const coverage = (hits: number) => ({ text: `SF:a.js\nDA:2,${hits}\nend_of_record\n`, sourceRoot: '/repo' });
  const old = { ...input({ 'a.js': source }), coverage: coverage(1) };
  const next = { ...input({ 'a.js': source, 'b.js': source }), coverage: coverage(0) };
  const before = await analyzeSnapshot(old, [], history);
  const after = await analyzeSnapshot(next, [], history);
  const baseline = await analyzeSnapshot(next);
  assert.equal(before.findings?.some(({ category }) => category === 'duplication'), false);
  assert.equal(after.findings?.some(({ category, path, related }) => category === 'duplication'
    && path === 'a.js' && related?.[0]?.path === 'b.js'), true);
  assert.ok(before.measurements.some(({ definition, value }) => definition === definitions.coverage && value === 1));
  assert.ok(after.measurements.some(({ definition, value }) => definition === definitions.coverage && value === 0));
  assert.deepEqual({ ...after, generatedAt: '' }, { ...baseline, generatedAt: '' });
});

test('a range keeps one language registry and its analysis steps while plugins and parser order stay the same', async () => {
  const history = new HistoryCache();
  const plugins = withLanguageJs();
  const parsers = {};
  const languages = history.languages(plugins, parsers);
  assert.equal(history.languages(plugins, parsers), languages);
  const snapshot = input({ 'a.js': 'let x = 1;' });
  const steps = selectAnalysisSources(snapshot.snapshot, false, languages).steps;
  assert.equal(selectAnalysisSources(input({ 'a.js': 'let x = 2;' }).snapshot, false, languages).steps, steps);
  assert.notEqual(selectAnalysisSources(snapshot.snapshot, true, languages).steps, steps, 'other phase inputs plan other steps');

  const reordered = history.languages(plugins, { ...parsers });
  assert.notEqual(reordered, languages, 'another parser order builds another registry');
  assert.notEqual(selectAnalysisSources(snapshot.snapshot, false, reordered).steps, steps);
  assert.notEqual(history.languages([...plugins], { ...parsers }), reordered, 'other plugins build another registry');
  const reused = await analyzeSnapshot(snapshot, [], history, history.languages(plugins, parsers));
  assert.deepEqual({ ...reused, generatedAt: '' }, { ...await analyzeSnapshot(snapshot), generatedAt: '' });
});

test('a parse that rejects its input is reused for the same blob; a crash runs again', async () => {
  const parses = new Map<string, number>();
  const languages = threadLanguages(parses);
  const cache = new HistoryCache();
  const files = { 'ok.fx': 'a', 'rejected.fx': '! a', 'crashed.fx': '# a', 'recovered.fx': '? a' };
  await analyzeSnapshot(input(files), [], cache, languages);
  const next = input({ ...files, 'new.fx': 'b' });
  const reused = await analyzeSnapshot(next, [], cache, languages);
  assert.deepEqual(Object.fromEntries(parses), { 'ok.fx': 1, 'rejected.fx': 1, 'crashed.fx': 2, 'recovered.fx': 1, 'new.fx': 1 });
  const fresh = await analyzeSnapshot(next, [], undefined, threadLanguages());
  assert.deepEqual({ ...reused, generatedAt: '' }, { ...fresh, generatedAt: '' });
  const states = (path: string) => reused.diagnostics.filter(row => row.path === path).map(({ operation, state }) => `${operation} ${state}`);
  assert.deepEqual(states('rejected.fx').filter(row => row.startsWith('test-fx')), ['test-fx/parse failed', 'test-fx-reader/read blocked']);
});

test('only a parser\'s syntax error marks invalid input', async () => {
  const failing = (role: 'provider' | 'inspection', error: Error): Plugin => ({ id: 'test-' + role, version: '1', api: pluginApi,
    kinds: ['analysis'], produces: [{ contract: role === 'provider' ? codeStructure.id : measurements.id, persistence: 'transient' }],
    operations: [{ id: 'run', role, inputs: { file: sourceFile }, output: role === 'provider' ? codeStructure : measurements,
      execute() { throw error; } }] });
  const kinds: string[] = [];
  for (const [role, error] of [['provider', new SyntaxError('a')], ['provider', new TypeError('b')], ['inspection', new SyntaxError('c')]] as const) {
    const tasks = plan({ plugins: [failing(role, error)], select: [`test-${role}/run`], inputs: new Map([['file', sourceFile.id]]) });
    const outcomes = await execute(tasks, new Map([['file', { contract: sourceFile.id, value: { path: 'a', bytes: Buffer.from('a') } }]]));
    const outcome = outcomes.get(`test-${role}/run`)!;
    kinds.push(outcome.state === 'failed' ? outcome.kind : outcome.state);
  }
  assert.deepEqual(kinds, ['invalid-input', 'error', 'error']);
  const rejected = { state: 'failed', kind: 'invalid-input', reason: 'a' } as const;
  const crashed = { state: 'failed', kind: 'error', reason: 'a' } as const;
  const blocked = { state: 'blocked', reason: 'Unavailable inputs: syntax' } as const;
  const warned = { state: 'completed', product: { contract: 'c', value: 1 }, diagnostics: [{ message: 'm' }] } as const;
  assert.equal(reusableOutcomes(new Map<string, Outcome>([['a', rejected], ['b', blocked]])), true);
  assert.equal(reusableOutcomes(new Map<string, Outcome>([['a', crashed], ['b', blocked]])), false);
  assert.equal(reusableOutcomes(new Map([['a', warned]])), false);
});
