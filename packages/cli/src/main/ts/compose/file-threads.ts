import { Worker } from 'node:worker_threads';
import type { MessagePort } from 'node:worker_threads';
import { execute } from '@repometry/core/internal/engine/execute.js';
import type { Outcome } from '@repometry/core/internal/engine/execute.js';
import type { OperationCacheOptions } from '@repometry/core/internal/engine/operation-cache.js';
import type { PlannedOperation } from '@repometry/core/internal/engine/plan.js';
import { isRecord } from '@repometry/core/internal/engine/plugin.js';
import type { Product } from '@repometry/core/internal/engine/plugin.js';
import { codeStructure, recoveredSyntax } from '@repometry/core/internal/model/code-structure.js';
import type { CodeStructure } from '@repometry/core/internal/model/code-structure.js';
import { sourceFile } from '@repometry/core/internal/model/snapshot.js';
import type { SourceFile } from '@repometry/core/internal/model/source.js';
import type { LanguageRegistry } from './languages.js';
import { filePlan, filesStep } from './phases.js';

// Inspecting the files of a commit on several threads. Each thread recreates the plugins and runs whole file plans; the
// caller records the outcomes in file order, so the report does not depend on which thread finished first.

/** How to start the threads: the script recreates the plugins from `data` and calls {@link serveFileThread}. */
export interface FileThreads {
  /** The most threads to start. */
  readonly count: number;
  readonly script: URL;
  readonly data: unknown;
}

/** A file to inspect with its plan, which `plan` names for the thread to rebuild: provider, inspections and claiming plugins. */
export interface FileJob {
  readonly file: SourceFile;
  readonly plan: string;
  readonly tasks: readonly PlannedOperation[];
  readonly facts: CodeStructure | undefined;
}

/** A thread starts only with at least this many files to inspect, so its start-up stays a small part of its work. */
export const minimumFilesPerThread = 256;

/** Runs a file's plan on its bytes and, when a repository provider read it, its structure. */
export function executeFile(file: SourceFile, tasks: readonly PlannedOperation[], facts: CodeStructure | undefined,
  cache?: OperationCacheOptions): Promise<ReadonlyMap<string, Outcome>> {
  const products = new Map<string, Product>([['file', { contract: sourceFile.id, value: file }]]);
  if (facts) products.set('syntax', { contract: codeStructure.id, value: facts });
  return execute(tasks, products, cache);
}

export interface FileThreadRun {
  /** The outcomes of the job at this index, once a thread has inspected it. */
  outcomes(index: number): Promise<ReadonlyMap<string, Outcome>>;
  close(): Promise<void>;
}

/** Starts threads for the jobs, one per {@link minimumFilesPerThread} files up to `count`; none when fewer than two would start. */
export function startFileThreads(threads: FileThreads, jobs: readonly FileJob[]): FileThreadRun | undefined {
  const size = Math.min(threads.count, Math.floor(jobs.length / minimumFilesPerThread));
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
  let next = 0;
  let closing = false;
  const finished = new Set<Worker>();
  const take = () => {
    // Smaller batches towards the end keep the threads finishing together.
    const count = Math.max(1, Math.min(64, Math.ceil((jobs.length - next) / (size * 4))));
    const batch = jobs.slice(next, next + count).map((job, offset) => encodeJob(job, next + offset));
    next += batch.length;
    return batch;
  };
  const workers = Array.from({ length: size }, () => {
    const worker = new Worker(threads.script, { workerData: threads.data });
    worker.on('message', (reply: ThreadReply) => {
      if ('error' in reply) return fail(new Error(reply.error));
      for (const { index, outcomes } of reply.done ?? []) settled[index]!.resolve(decodeOutcomes(outcomes));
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
type EncodedOutcome = Exclude<Outcome, { state: 'completed' }>
  | { readonly state: 'completed'; readonly contract: string; readonly value: EncodedValue; readonly diagnostics?: readonly { message: string; path?: string }[] };

function encodeValue(value: unknown): EncodedValue {
  return isRecord(value) && Object.hasOwn(value, recoveredSyntax)
    ? { value, recovered: (value as Record<symbol, unknown>)[recoveredSyntax] } : { value };
}

function decodeValue({ value, recovered }: EncodedValue): unknown {
  return recovered === undefined ? value : { ...value as object, [recoveredSyntax]: recovered };
}

export function encodeOutcomes(outcomes: ReadonlyMap<string, Outcome>): readonly (readonly [string, EncodedOutcome])[] {
  return [...outcomes].map(([key, outcome]) => [key, outcome.state !== 'completed' ? outcome : {
    state: 'completed', contract: outcome.product.contract, value: encodeValue(outcome.product.value),
    ...(outcome.diagnostics === undefined ? {} : { diagnostics: outcome.diagnostics }),
  }]);
}

export function decodeOutcomes(entries: readonly (readonly [string, EncodedOutcome])[]): ReadonlyMap<string, Outcome> {
  return new Map(entries.map(([key, outcome]) => [key, outcome.state !== 'completed' ? outcome : {
    state: 'completed', product: { contract: outcome.contract, value: decodeValue(outcome.value) },
    ...(outcome.diagnostics === undefined ? {} : { diagnostics: outcome.diagnostics }),
  }]));
}
