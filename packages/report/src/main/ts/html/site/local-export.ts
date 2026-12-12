import { mkdir, rm } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { MessageChannel, Worker } from 'node:worker_threads';
import type { LanguageLookup } from '@repometry/core/internal/model/language.js';
import type { Subject } from '@repometry/core/internal/model/snapshot.js';
import type { SiteOptions } from './export-site.js';
import type { Progress } from '@repometry/core/internal/model/progress.js';
import type { ExportWorkerInput, ExportWorkerResult, LookupRequest } from './local-export-worker.js';
import type { RecordWorkerInput } from './local-export-record-worker.js';

interface ProjectionWorkerOptions {
  readonly directory: string;
  readonly staging: string;
  readonly spool: string;
  readonly site: SiteOptions;
  readonly cache?: string;
}

export async function prepareInWorkers(
  subjects: readonly Subject[], { directory, staging, spool, site: { languages, components, progress }, cache }: ProjectionWorkerOptions,
): Promise<readonly ExportWorkerResult[] | undefined> {
  const count = Math.min(6, availableParallelism() - 1, Math.ceil(subjects.length / 80));
  if (count < 2) return undefined;
  await Promise.all([mkdir(spool), mkdir(join(staging, 'dependencies'))]);
  const batchSize = Math.ceil(subjects.length / count);
  const fleet: Worker[] = [];
  const done = sharedCounter();
  const report = reportProgress(done, subjects.length, 'inspections read', progress);
  try {
    const jobs: Promise<ExportWorkerResult>[] = [];
    for (let start = 0; start < subjects.length; start += batchSize) {
      const { port1, port2 } = new MessageChannel();
      const signal = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
      const input: ExportWorkerInput = { directory, staging, spool, subjects: subjects.slice(start, start + batchSize), components,
        catalog: languages?.catalog, cache, syntax: languages?.syntax !== undefined, lookup: port2, signal, done };
      const worker = new Worker(new URL('./local-export-worker.js', import.meta.url), {
        workerData: input, transferList: [port2], execArgv: [],
        resourceLimits: { maxOldGenerationSizeMb: 144, maxYoungGenerationSizeMb: 24 },
      });
      fleet.push(worker);
      port1.on('message', (request: LookupRequest) => {
        port1.postMessage({ sequence: request.sequence, ...languageValue(languages, request) });
        Atomics.store(signal, 0, request.sequence);
        Atomics.notify(signal, 0);
      });
      worker.once('exit', () => port1.close());
      jobs.push(workerResult(worker));
    }
    return await Promise.all(jobs);
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error)
      || (error.code !== 'ERR_WORKER_OUT_OF_MEMORY' && error.code !== 'ERR_WORKER_INIT_FAILED')) throw error;
  } finally {
    clearInterval(report);
    await Promise.all(fleet.map(worker => worker.terminate()));
  }
  await Promise.all([rm(spool, { recursive: true, force: true }), rm(join(staging, 'dependencies'), { recursive: true, force: true })]);
  return undefined;
}

function languageValue(languages: LanguageLookup | undefined, { kind, key }: LookupRequest) {
  try {
    return { value: kind === 'id' ? languages?.id(key) : languages?.syntax?.(key) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

interface RecordWorkerOptions {
  readonly pathIndex: string;
  readonly staging: string;
  readonly raw: string;
  readonly count: number;
  readonly progress?: Progress;
  readonly projected?: boolean;
}

export async function prepareRecordsInWorkers(shas: readonly string[],
  { pathIndex, staging, raw, count, progress, projected = false }: RecordWorkerOptions) {
  const spool = join(staging, 'records');
  await Promise.all([mkdir(spool), mkdir(join(staging, 'details'))]);
  const batchSize = Math.ceil(shas.length / count);
  const fleet: Worker[] = [];
  const done = sharedCounter();
  const report = reportProgress(done, shas.length, 'commits written', progress);
  try {
    const jobs: Promise<Set<string>>[] = [];
    for (let start = 0; start < shas.length; start += batchSize) {
      const input: RecordWorkerInput = { shas: shas.slice(start, start + batchSize), pathIndex, staging, raw, spool, projected, done };
      const worker = new Worker(new URL('./local-export-record-worker.js', import.meta.url), { workerData: input, execArgv: [] });
      fleet.push(worker);
      jobs.push(workerResult(worker));
    }
    const paths = new Set((await Promise.all(jobs)).flatMap(assets => [...assets]));
    return { spool, paths };
  } finally {
    clearInterval(report);
    await Promise.all(fleet.map(worker => worker.terminate()));
  }
}

function sharedCounter(): Int32Array {
  return new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
}

/** Workers count what they finished in a shared counter; the main thread reads it once a second for the progress lines. */
function reportProgress(done: Int32Array, total: number, unit: string, progress: Progress | undefined) {
  return setInterval(() => progress?.step(Atomics.load(done, 0), total, unit), 1000).unref();
}

function workerResult<T>(worker: Worker): Promise<T> {
  const result = new Promise<T>((resolve, reject) => {
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', code => reject(new Error(`Report export worker exited before reporting its result (${code})`)));
  });
  // If starting another worker throws, this worker can still exit during cleanup.
  void result.catch(() => undefined);
  return result;
}
