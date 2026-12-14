import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { deserialize } from 'node:v8';
import { MessageChannel, Worker } from 'node:worker_threads';
import { definitions } from '@repometry/core/internal/model/measurement.js';
import { digest } from '@repometry/core/internal/model/snapshot.js';
import { licenseDependencyInventory } from '@repometry/core/internal/model/license-evidence.js';
import type { Subject } from '@repometry/core/internal/model/snapshot.js';
import type { ExportWorkerInput, ExportWorkerResult, LookupRequest } from '@repometry/report/internal/html/site/local-export-worker.js';
import { LocalReportStore } from '@repometry/report/internal/json/store/local-store.js';
import { reportSchema } from '@repometry/report/internal/json/validation/report.js';
import type { Report } from '@repometry/report/internal/json/validation/report.js';

const worker = import.meta.resolve('@repometry/report/internal/html/site/local-export-worker.js');
const subject = (char: string): Subject => ({ kind: 'commit', id: char.repeat(40) });
const dependency = { name: 'left-pad', version: '1.3.0', license: 'MIT', groups: [], line: 1, endLine: 1 };
const inventory = [{ path: 'package-lock.json', packages: [dependency], groups: [], licenseKinds: { osi: 1, other: 0, unknown: 0 } }];

function report(char: string, lines: number, withDependencies = false): Report {
  return { schema: reportSchema, subject: subject(char), generatedAt: '2026-01-01T00:00:00Z', appliedConfig: { profile: 'fixture' },
    definitions: { [definitions.lines]: 'Physical lines' }, status: 'complete', scope: { files: 1, parsed: 1 }, diagnostics: [],
    measurements: [{ definition: definitions.lines, target: 'file', path: 'src/a.js', value: lines }],
    ...withDependencies ? { pluginData: { metrics: [], measured: [], rules: [],
      products: { [licenseDependencyInventory]: [{ operation: 'license/inventory', value: inventory }] } } } : {} };
}

/** A store with the given reports, and a staging and a spool directory as an export would make them. */
async function workplace(t: TestContext, reports: readonly Report[]) {
  const root = await mkdtemp(join(tmpdir(), 'repometry-export-worker-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = join(root, 'store');
  for (const item of reports) await new LocalReportStore(store).save(item, { deferSummary: true });
  const staging = join(root, 'staging');
  const spool = join(staging, 'spool');
  await mkdir(join(staging, 'dependencies'), { recursive: true });
  await mkdir(spool);
  return { root, store, staging, spool, cache: join(root, 'cache') };
}

/** Runs the worker over the subjects; `answer` replies to its language lookups the way the exporting thread does. */
async function run(t: TestContext, input: Pick<ExportWorkerInput, 'directory' | 'staging' | 'spool' | 'subjects' | 'cache'>,
  answer?: (request: LookupRequest) => object): Promise<ExportWorkerResult | Error> {
  const { port1, port2 } = new MessageChannel();
  const signal = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  const done = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  port1.on('message', (request: LookupRequest) => {
    port1.postMessage({ sequence: request.sequence, ...answer?.(request) });
    Atomics.store(signal, 0, request.sequence);
    Atomics.notify(signal, 0);
  });
  const thread = new Worker(new URL(worker), {
    workerData: { ...input, catalog: answer ? [] : undefined, syntax: false, lookup: port2, signal, done } satisfies ExportWorkerInput,
    transferList: [port2], execArgv: [],
  });
  t.after(async () => {
    port1.close();
    await thread.terminate();
  });
  const outcome = await new Promise<ExportWorkerResult | Error>(resolve => {
    thread.once('message', resolve);
    thread.once('error', resolve);
  });
  if (!(outcome instanceof Error)) assert.equal(Atomics.load(done, 0), outcome.prepared.length, 'the shared counter counts what was prepared');
  return outcome;
}

for (const cached of [false, true]) {
  test(`a worker ${cached ? 'with' : 'without'} a projection cache skips an inspection that is not published yet and keeps the rest`, async t => {
    const { store, staging, spool, cache } = await workplace(t, [report('a', 3), report('c', 5)]);
    await mkdir(join(store, 'commits', 'b'.repeat(40)), { recursive: true });
    const result = await run(t, { directory: store, staging, spool, subjects: [subject('a'), subject('b'), subject('c'), subject('d')],
      cache: cached ? cache : undefined }) as ExportWorkerResult;
    assert.deepEqual(result.prepared.map(item => item.row.sha), ['a'.repeat(40), 'c'.repeat(40)]);
    for (const { row, contents } of result.prepared) {
      assert.equal(contents, digest(await new LocalReportStore(store).text({ kind: 'commit', id: row.sha })));
      assert.equal((deserialize(await readFile(join(spool, row.sha))) as { sha: string }).sha, row.sha);
    }
    assert.deepEqual((await readdir(spool)).sort(), ['a'.repeat(40), 'c'.repeat(40)]);
    assert.deepEqual(result.dependencies, []);
  });
}

for (const cached of [false, true]) {
  test(`a worker ${cached ? 'with' : 'without'} a projection cache writes the dependency files once, however many inspections share them`, async t => {
    const { store, staging, spool, cache } = await workplace(t, [report('a', 3, true), report('b', 4, true)]);
    const input = { directory: store, staging, spool, subjects: [subject('a'), subject('b')], cache: cached ? cache : undefined };
    const first = await run(t, input) as ExportWorkerResult;
    // The index and its parts, each once, named by the digest of its bytes.
    assert.ok(first.dependencies.length >= 2);
    assert.deepEqual([...first.dependencies].sort(), (await readdir(join(staging, 'dependencies'))).map(name => `dependencies/${name}`).sort());
    const bytes = new Map(await Promise.all(first.dependencies.map(async path => [path, await readFile(join(staging, path))] as const)));
    for (const [path, contents] of bytes) {
      assert.match(path, /^dependencies\/[a-f0-9]{64}\.tsv$/);
      assert.equal(digest(contents), path.slice('dependencies/'.length, -'.tsv'.length));
    }
    // Another worker over the same staging finds the content-addressed files in place and still lists them.
    await mkdir(join(staging, 'spool-2'));
    const again = await run(t, { ...input, spool: join(staging, 'spool-2') }) as ExportWorkerResult;
    assert.deepEqual(again.dependencies, first.dependencies);
    for (const [path, contents] of bytes) assert.deepEqual(await readFile(join(staging, path)), contents, path);
  });
}

test('a worker with a warm projection cache spools the same records and prepares the same rows as the cold one', async t => {
  const { store, staging, spool, cache } = await workplace(t, [report('a', 3, true), report('b', 4)]);
  const input = { directory: store, staging, spool, subjects: [subject('a'), subject('b')], cache };
  const cold = await run(t, input) as ExportWorkerResult;
  const frames = async (directory: string) => Promise.all(['a', 'b'].map(async char =>
    deserialize(await readFile(join(directory, char.repeat(40)))) as { records: Buffer }));
  const decoded = (items: readonly { records: Buffer }[]) => items.map(item => ({ ...item, records: deserialize(item.records) as unknown }));
  const coldFrames = await frames(spool);
  assert.ok(cold.prepared.every(item => item.signature !== undefined), 'a cacheable inspection carries a signature');
  const caches = await readdir(cache, { recursive: true });
  assert.ok(caches.some(name => name.endsWith('.gz') && name.includes('inspections')), caches.join());
  await mkdir(join(staging, 'warm'));
  const warm = await run(t, { ...input, spool: join(staging, 'warm') }) as ExportWorkerResult;
  assert.deepEqual(warm, cold);
  assert.deepEqual(decoded(await frames(join(staging, 'warm'))), decoded(coldFrames));
});

for (const [name, answer, message] of [
  ['a failed lookup', (request: LookupRequest) => ({ error: `no language for ${request.key}` }), 'no language for src/a.js'],
  ['a reply for another request', (request: LookupRequest) => ({ sequence: request.sequence + 1 }),
    'Report export received no matching language reply'],
] as const) {
  test(`${name} in the exporting thread fails the worker with its cause and leaves no spool frame`, async t => {
    const { store, staging, spool } = await workplace(t, [report('a', 3)]);
    // The reply names another sequence than the one the signal announces, or carries the lookup's error.
    const reply = (request: LookupRequest) => answer(request);
    const outcome = await run(t, { directory: store, staging, spool, subjects: [subject('a')] }, reply);
    assert.ok(outcome instanceof Error);
    assert.equal(outcome.message, message);
    assert.deepEqual(await readdir(spool), []);
  });
}
