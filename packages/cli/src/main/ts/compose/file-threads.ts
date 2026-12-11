import { Worker } from 'node:worker_threads';
import type { MessagePort } from 'node:worker_threads';
import type { Outcome } from '@repometry/core/internal/engine/execute.js';
import type { PlannedOperation } from '@repometry/core/internal/engine/plan.js';
import { isRecord } from '@repometry/core/internal/engine/plugin.js';
import { codeStructure, recoveredSyntax } from '@repometry/core/internal/model/code-structure.js';
import type { CodeStructure } from '@repometry/core/internal/model/code-structure.js';
import { findingResult } from '@repometry/core/internal/model/finding.js';
import { measurements } from '@repometry/core/internal/model/measurement.js';
import { sourceFile } from '@repometry/core/internal/model/snapshot.js';
import { executeFile } from '@repometry/core/internal/usecases/analysis/file-execution.js';
import type { FileJob, FileRun } from '@repometry/core/internal/usecases/analysis/file-execution.js';
import type { LanguageRegistry } from './languages.js';
import { filePlan, filesStep } from '@repometry/core/internal/usecases/analysis/phases.js';

// Inspecting the files of a commit on several threads. Each thread recreates the plugins and runs whole file plans; the
// caller records the outcomes in file order, so the report does not depend on which thread finished first.

/** How to start the threads: the script recreates the plugins from `data` and calls {@link serveFileThread}. */
export interface FileThreads {
  /** The most threads to start. */
  readonly count: number;
  readonly script: URL;
  readonly data: unknown;
}

/** A thread starts only with at least this many files to inspect, so its start-up stays a small part of its work. */
export const minimumFilesPerThread = 256;

/** A thread starts only with this much memory available: the large files of nodejs/node take up to 0.8 GiB on each. */
const memoryPerThread = 1024 ** 3;

// Jobs for a single scan-only inspection can fill up to four workers.
const scanOnlyThreads = 4;

export function fileThreadCount(count: number, jobs: readonly FileJob[], availableMemory: number): number {
  const size = Math.min(count, Math.floor(jobs.length / minimumFilesPerThread), Math.floor(availableMemory / memoryPerThread));
  if (size <= scanOnlyThreads) return size;
  let substantial = 0;
  for (const job of jobs) if (!job.scanOnly) substantial++;
  return Math.min(size, Math.max(scanOnlyThreads, Math.floor(substantial / minimumFilesPerThread)));
}

/**
 * Starts threads for the jobs within the CPU, memory, and workload limits. The caller handles the work when fewer than two threads would start.
 * `inspected` hears how many jobs are done.
 */
export function startFileThreads(threads: FileThreads, jobs: readonly FileJob[], inspected: (count: number) => void = () => {}): FileRun | undefined {
  const size = fileThreadCount(threads.count, jobs, process.availableMemory());
  if (size < 2) return undefined;
  const settled = jobs.map(() => {
    let resolve!: (outcomes: ReadonlyMap<string, Outcome>) => void, reject!: (error: Error) => void;
    const promise = new Promise<ReadonlyMap<string, Outcome>>((done, failed) => { resolve = done; reject = failed; });
    return { promise, resolve, reject };
  });
  // A failure rejects every waiting job; the caller sees the first one it waits for.
  for (const { promise } of settled) promise.catch(() => {});
  const fail = (error: unknown) => {
    for (const { reject } of settled) reject(error instanceof Error ? error : new Error(String(error)));
  };
  // The largest files go first, and a batch holds a share of the bytes left, so the threads finish together.
  const order = jobs.map((_, index) => index).sort((left, right) => jobs[right]!.file.bytes.byteLength - jobs[left]!.file.bytes.byteLength);
  let bytesLeft = jobs.reduce((total, { file }) => total + file.bytes.byteLength, 0);
  let next = 0;
  let done = 0;
  let closing = false;
  const finished = new Set<Worker>();
  const take = () => {
    const share = bytesLeft / (size * 4);
    const batch: ThreadJob[] = [];
    for (let bytes = 0; next < order.length && batch.length < 16; next++) {
      const job = jobs[order[next]!]!;
      bytes += job.file.bytes.byteLength;
      if (batch.length && bytes > share) break;
      bytesLeft -= job.file.bytes.byteLength;
      batch.push(encodeJob(job, order[next]!));
    }
    return batch;
  };
  const workers = Array.from({ length: size }, () => {
    const worker = new Worker(threads.script, { workerData: threads.data });
    worker.on('message', (reply: ThreadReply) => {
      if ('error' in reply) return fail(new Error(reply.error));
      for (const { index, outcomes } of reply.done ?? []) settled[index]!.resolve(decodeOutcomes(outcomes));
      inspected(done += reply.done?.length ?? 0);
      const batch = take();
      if (batch.length) worker.postMessage({ jobs: batch } satisfies ThreadRequest, batch.map(({ bytes }) => bytes.buffer as ArrayBuffer));
      else {
        finished.add(worker);
        void worker.terminate();
      }
    });
    worker.on('error', fail);
    worker.on('exit', code => {
      if (!closing && !finished.has(worker)) fail(new Error(`A file thread exited with code ${code} before its files were inspected`));
    });
    return worker;
  });
  return {
    outcomes: index => settled[index]!.promise,
    async close() {
      closing = true;
      fail(new Error('File threads closed'));
      await Promise.all(workers.map(worker => worker.terminate()));
    },
  };
}

/** Serves a thread: rebuilds each requested plan from the plugins the thread loaded and runs it on the file. */
export function serveFileThread(port: MessagePort, languages: LanguageRegistry): void {
  const step = filesStep(languages);
  const plans = new Map<string, readonly PlannedOperation[]>();
  const planned = (key: string, keys: readonly string[]) => {
    let tasks = plans.get(key);
    if (tasks === undefined) {
      const [providerKey, inspectionKeys, pluginIds] = JSON.parse(key) as [string | null, string[], string[]];
      const provider = providerKey === null ? undefined : languages.providers.find(({ key }) => key === providerKey);
      const inspections = inspectionKeys.map(id => step.inspections.find(({ key }) => key === id));
      const plugins = pluginIds.map(id => step.candidates.find(plugin => plugin.id === id));
      if ((providerKey !== null && !provider) || inspections.includes(undefined) || plugins.includes(undefined)) {
        throw new Error('A file thread loaded different plugins: ' + key);
      }
      tasks = filePlan(provider, inspections as NonNullable<(typeof inspections)[number]>[], plugins as NonNullable<(typeof plugins)[number]>[]);
      plans.set(key, tasks);
    }
    if (tasks.length !== keys.length || tasks.some(({ key }, index) => key !== keys[index])) {
      throw new Error('A file thread planned different operations: ' + key);
    }
    return tasks;
  };
  port.on('message', ({ jobs }: ThreadRequest) => {
    void (async () => {
      const done: ThreadResult[] = [];
      for (const job of jobs) {
        const file = { path: job.path, bytes: job.buffer ? Buffer.from(job.bytes.buffer, job.bytes.byteOffset, job.bytes.byteLength) : job.bytes };
        const facts = job.facts === undefined ? undefined : decodeValue(job.facts) as CodeStructure;
        done.push({ index: job.index, outcomes: encodeOutcomes(await executeFile(file, planned(job.plan, job.keys), facts)) });
      }
      return done;
    })().then(done => port.postMessage({ done } satisfies ThreadReply),
      (error: unknown) => port.postMessage({ error: error instanceof Error ? error.message : String(error) } satisfies ThreadReply));
  });
  port.postMessage({} satisfies ThreadReply);
}

interface ThreadJob {
  readonly index: number;
  readonly path: string;
  readonly bytes: Uint8Array;
  /** Whether the bytes were a Buffer, which plugins may rely on, rather than a plain Uint8Array. */
  readonly buffer: boolean;
  readonly plan: string;
  readonly keys: readonly string[];
  readonly facts?: EncodedValue;
}

interface ThreadRequest { readonly jobs: readonly ThreadJob[] }
interface ThreadResult { readonly index: number; readonly outcomes: readonly (readonly [string, EncodedOutcome])[] }
type ThreadReply = { readonly done?: readonly ThreadResult[] } | { readonly error: string };

function encodeJob({ file, plan, tasks, facts }: FileJob, index: number): ThreadJob {
  // A copy of the file's own bytes: a Buffer may view a much larger shared allocation, which a message would copy whole.
  return { index, path: file.path, bytes: new Uint8Array(file.bytes), buffer: Buffer.isBuffer(file.bytes), plan,
    keys: tasks.map(({ key }) => key), ...(facts === undefined ? {} : { facts: encodeValue(facts) }) };
}

// A message drops symbol keys, so the recovery details a parser attaches to a structure travel beside it.
interface EncodedValue { readonly value: unknown; readonly recovered?: unknown }
interface EncodedProduct extends EncodedValue {
  /** Structured cloning drops frozen property attributes. Preserve them on measured rows. */
  readonly frozenMeasurements?: true | readonly number[];
}
type EncodedOutcome = Exclude<Outcome, { state: 'completed' }>
  | { readonly state: 'completed'; readonly contract: string; readonly value: EncodedProduct; readonly diagnostics?: readonly { message: string; path?: string }[] };

function encodeValue(value: unknown): EncodedValue {
  return isRecord(value) && Object.hasOwn(value, recoveredSyntax)
    ? { value, recovered: (value as Record<symbol, unknown>)[recoveredSyntax] } : { value };
}

function decodeValue({ value, recovered }: EncodedValue): unknown {
  return recovered === undefined ? value : { ...value as object, [recoveredSyntax]: recovered };
}

function measurementRows(contract: string, value: unknown): readonly unknown[] | undefined {
  if (contract === measurements.id && Array.isArray(value)) return value;
  if (contract === findingResult.id && isRecord(value) && Array.isArray(value.measurements)) return value.measurements;
  return undefined;
}

function encodeProduct(contract: string, value: unknown): EncodedProduct {
  const encoded = encodeValue(value);
  const rows = measurementRows(contract, value);
  if (!rows?.length) return encoded;
  if (rows.every(Object.isFrozen)) return { ...encoded, frozenMeasurements: true };
  const frozen = rows.flatMap((row, index) => Object.isFrozen(row) ? [index] : []);
  return frozen.length ? { ...encoded, frozenMeasurements: frozen } : encoded;
}

function decodeProduct(contract: string, encoded: EncodedProduct): unknown {
  const value = decodeValue(encoded);
  const frozen = encoded.frozenMeasurements;
  if (frozen === undefined) return value;
  const rows = measurementRows(contract, value);
  if (rows) {
    if (frozen === true) for (const row of rows) Object.freeze(row);
    else for (const index of frozen) Object.freeze(rows[index]);
  }
  return value;
}

function encodeOutcomes(outcomes: ReadonlyMap<string, Outcome>): readonly (readonly [string, EncodedOutcome])[] {
  return [...outcomes].map(([key, outcome]) => [key, outcome.state !== 'completed' ? outcome : {
    state: 'completed', contract: outcome.product.contract, value: encodeProduct(outcome.product.contract, outcome.product.value),
    ...(outcome.diagnostics === undefined ? {} : { diagnostics: outcome.diagnostics }),
  }]);
}

function decodeOutcomes(entries: readonly (readonly [string, EncodedOutcome])[]): ReadonlyMap<string, Outcome> {
  return new Map(entries.map(([key, outcome]) => [key, outcome.state !== 'completed' ? outcome : {
    state: 'completed', product: { contract: outcome.contract, value: decodeProduct(outcome.contract, outcome.value) },
    ...(outcome.diagnostics === undefined ? {} : { diagnostics: outcome.diagnostics }),
  }]));
}
