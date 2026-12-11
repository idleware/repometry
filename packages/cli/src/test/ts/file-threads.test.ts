import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Outcome } from '@repometry/core/internal/engine/execute.js';
import { recoveredSyntax } from '@repometry/core/internal/model/code-structure.js';
import type { CodeStructure } from '@repometry/core/internal/model/code-structure.js';
import { digest } from '@repometry/core/internal/model/snapshot.js';
import type { AnalysisInput } from '@repometry/core/internal/usecases/inspect.js';
import { fileThreadCount, minimumFilesPerThread, startFileThreads } from '../../main/ts/compose/file-threads.js';
import type { FileJob } from '@repometry/core/internal/usecases/analysis/file-execution.js';
import type { FileThreads } from '../../main/ts/compose/file-threads.js';
import { filePlan, filesStep } from '@repometry/core/internal/usecases/analysis/phases.js';
import { analyzeSnapshot } from './helpers/analysis.js';
import { threadLanguages } from './helpers/thread-plugins.js';

const threads: FileThreads = { count: 2, script: new URL('./helpers/thread-fixture.js', import.meta.url), data: undefined };

function parseJobs(texts: readonly string[]): FileJob[] {
  const languages = threadLanguages();
  const provider = languages.providers.find(({ key }) => key === 'test-fx/parse')!;
  const plugins = filesStep(languages).candidates.filter(({ id }) => id === 'test-fx');
  const tasks = filePlan(provider, [], plugins);
  const plan = JSON.stringify([provider.key, [], ['test-fx']]);
  return texts.map((text, index) => ({ file: { path: `f${index}.fx`, bytes: Buffer.from(text) }, plan, tasks, scanOnly: false, facts: undefined }));
}

function parse(outcomes: ReadonlyMap<string, Outcome>): Outcome {
  return outcomes.get('test-fx/parse')!;
}

test('file threads start only for enough files, two at least', () => {
  assert.equal(startFileThreads(threads, parseJobs(Array(2 * minimumFilesPerThread - 1).fill('a'))), undefined);
  assert.equal(startFileThreads({ ...threads, count: 1 }, parseJobs(Array(4 * minimumFilesPerThread).fill('a'))), undefined);
});

test('scan-only work cannot grow the pool past four threads', () => {
  const parsed = parseJobs(['example'])[0]!;
  const parseTask = parsed.tasks[0]!;
  const inspection = { ...parseTask, key: 'fixture/inspect', operation: { ...parseTask.operation, role: 'inspection' as const } };
  const otherInspection = { ...parsed, tasks: [inspection] };
  const scanOnly = { ...otherInspection, scanOnly: true };
  const jobs = (job: FileJob, threads: number): FileJob[] => Array(threads * minimumFilesPerThread).fill(job);
  const memory = 16 * 1024 ** 3;
  const cheap = jobs(scanOnly, 8);
  assert.equal(fileThreadCount(16, cheap, memory), 4);
  assert.equal(fileThreadCount(16, jobs(parsed, 8), memory), 8);
  assert.equal(fileThreadCount(16, [...jobs(parsed, 5), ...cheap], memory), 5);
  assert.equal(fileThreadCount(16, [...jobs(otherInspection, 6), ...cheap], memory), 6);
  assert.equal(fileThreadCount(2, cheap, memory), 2);
  assert.equal(fileThreadCount(16, cheap, 2 * 1024 ** 3), 2);
  assert.equal(fileThreadCount(16, jobs(scanOnly, 3), memory), 3);
});

test('each job gets its own outcomes, whichever thread finishes first', async () => {
  // The first files are slow, so later ones finish before them.
  const counts: number[] = [];
  const texts = Array.from({ length: 2 * minimumFilesPerThread }, (_, index) => index < 4 ? `slow ${60 - index * 10}` : 'line\n'.repeat(index % 5));
  texts[5] = '! rejected';
  texts[6] = '# crashed';
  texts[7] = '? recovered';
  const jobs = parseJobs(texts);
  const run = startFileThreads(threads, jobs, done => counts.push(done));
  assert.ok(run);
  const finished: number[] = [];
  try {
    const outcomes = await Promise.all(jobs.map((_, index) => run.outcomes(index).then(result => {
      finished.push(index);
      return result;
    })));
    assert.notDeepEqual(finished, [...finished].sort((left, right) => left - right));
    assert.equal(counts.at(-1), jobs.length);
    for (const [index, result] of outcomes.entries()) {
      const outcome = parse(result);
      if (index === 5) assert.deepEqual(outcome, { state: 'failed', kind: 'invalid-input', reason: 'Unexpected token in f5.fx at line 1, column 1' });
      else if (index === 6) assert.deepEqual(outcome, { state: 'failed', kind: 'error', reason: 'Parser crashed on f6.fx' });
      else {
        assert.equal(outcome.state, 'completed');
        const structure = outcome.product.value as CodeStructure;
        assert.equal(structure.path, `f${index}.fx`);
        assert.equal(structure.lines, texts[index]!.split('\n').length);
        assert.deepEqual(structure[recoveredSyntax], index === 7 ? { reason: 'Unexpected token', location: 'line 1, column 1', omitted: 1 } : undefined);
      }
    }
  } finally {
    await run.close();
  }
});

test('an analysis on file threads saves the report one thread saves', async () => {
  const entries: [string, string][] = Array.from({ length: 2 * minimumFilesPerThread + 40 }, (_, index) => {
    const delay = index % 97 === 0 ? ' 20' : '';
    const text = index % 50 === 1 ? '!' : index % 50 === 2 ? '#' : index % 50 === 3 ? '?' : 'line\n'.repeat(index % 7);
    return [`src/${index}.fx`, text + delay];
  });
  entries.push(['web/ok.js', 'export function f(a) { return a ? 1 : 2; }\n'], ['web/bad.js', 'let = ;\n'],
    ['web/secret.js', 'const key = "AKIAIOSFODNN7EXAMPLE";\n']);
  const files = entries.map(([path, text]) => ({ path, bytes: Buffer.from(text) }));
  const input: AnalysisInput = { snapshot: { subject: { kind: 'commit', id: digest(JSON.stringify(entries)) }, files,
    blobIds: new Map(files.map(({ path, bytes }) => [path, digest(bytes)])) }, excludedOutput: null };
  const single = await analyzeSnapshot(input, [], undefined, threadLanguages());
  const threaded = await analyzeSnapshot(input, [], undefined, threadLanguages(), threads);
  assert.ok(single.diagnostics.some(({ message }) => message.startsWith('Unexpected token in src/1.fx')));
  assert.ok(single.diagnostics.some(({ path, state }) => path === 'src/3.fx' && state === 'partial'));
  assert.deepEqual({ ...threaded, generatedAt: '' }, { ...single, generatedAt: '' });
  const frozen = single.measurements.map(Object.isFrozen);
  assert.ok(frozen.includes(true));
  assert.deepEqual(threaded.measurements.map(Object.isFrozen), frozen);
});
