import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { serialize } from 'node:v8';
import { parentPort, receiveMessageOnPort, workerData } from 'node:worker_threads';
import type { MessagePort } from 'node:worker_threads';
import type { LanguageLookup } from '@repometry/core/internal/model/language.js';
import { dependencyAdvisories } from '@repometry/core/internal/model/dependency-advisory.js';
import { licenseDependencyInventory } from '@repometry/core/internal/model/license-evidence.js';
import type { Subject } from '@repometry/core/internal/model/snapshot.js';
import { type Component } from '../../json/projections/components.js';
import { inspectionAsset } from '../../json/projections/inspection-details.js';
import { projectCommitSummary } from '../../json/projections/commit-summary.js';
import { metricProjection } from '../../json/projections/metric-values.js';
import { hasCode } from '../../json/store/directory.js';
import { LocalReportStore } from '../../json/store/local-store.js';
import { InspectionPathCollector, type PathCollection } from '../../json/wire/inspection-path-index.js';
import { type CommitSummary } from '../../json/wire/summary-model.js';
import { loadDependencyAsset } from './dependency-assets.js';
import { prepareProjection, ProjectionBlocks } from './projection-cache.js';
import { collectProjectedPaths } from './projection-paths.js';

export interface ExportWorkerInput {
  readonly directory: string;
  readonly staging: string;
  readonly spool: string;
  readonly subjects: readonly Subject[];
  readonly components?: readonly Component[];
  readonly catalog?: LanguageLookup['catalog'];
  readonly cache?: string;
  readonly syntax: boolean;
  readonly lookup: MessagePort;
  readonly signal: Int32Array;
  /** Inspections prepared so far, shared by every worker, so the export can say how far it is. */
  readonly done: Int32Array;
}

export interface ExportWorkerResult {
  readonly prepared: readonly { readonly row: CommitSummary; readonly contents: string; readonly signature?: string }[];
  readonly paths: PathCollection;
  readonly dependencies: readonly string[];
}

export interface LookupRequest { readonly sequence: number; readonly kind: 'id' | 'syntax'; readonly key: string }

type LookupReply<T> = { readonly sequence: number; readonly value: T; readonly error?: string };

function remoteLanguages({ catalog, lookup, signal, syntax }: ExportWorkerInput): LanguageLookup | undefined {
  if (catalog === undefined) return undefined;
  let sequence = 0;
  // Lookup functions stay with the caller. Workers ask once per path or language and cache the result.
  function cache<T>(kind: LookupRequest['kind']): (key: string) => T {
    const known = new Map<string, T>();
    return key => {
      if (known.has(key)) return known.get(key)!;
      sequence = (sequence + 1) | 0;
      lookup.postMessage({ sequence, kind, key } satisfies LookupRequest);
      const value = waitForLookup<T>(lookup, signal, sequence);
      known.set(key, value);
      return value;
    };
  }
  return { catalog, id: cache('id'), ...(syntax ? { syntax: cache('syntax') } : {}) };
}

function waitForLookup<T>(port: MessagePort, signal: Int32Array, sequence: number): T {
  const deadline = performance.now() + 30_000;
  // A notification can arrive after the worker starts the next lookup. Wait for this reply's sequence.
  for (let ready = Atomics.load(signal, 0); ready !== sequence; ready = Atomics.load(signal, 0)) {
    const remaining = deadline - performance.now();
    if (remaining <= 0 || Atomics.wait(signal, 0, ready, remaining) === 'timed-out') {
      throw new Error('Report export language lookup timed out');
    }
  }
  for (let entry = receiveMessageOnPort(port); entry !== undefined; entry = receiveMessageOnPort(port)) {
    const reply = entry.message as LookupReply<T>;
    if (reply.sequence !== sequence) continue;
    if (reply.error !== undefined) throw new Error(reply.error);
    return reply.value;
  }
  throw new Error('Report export received no matching language reply');
}

async function prepare(input: ExportWorkerInput): Promise<ExportWorkerResult> {
  const store = new LocalReportStore(input.directory);
  const session = store.exportReader();
  const options = { components: input.components, languages: remoteLanguages(input) };
  const prepared: { row: CommitSummary; contents: string; signature?: string }[] = [];
  const paths = new InspectionPathCollector();
  const dependencies = new Set<string>();
  // Stored inventory objects are immutable and often shared by neighboring commits.
  const unchangedInventories = new WeakMap<object, string>();
  async function writeDependency(path: string, bytes: Buffer) {
    if (dependencies.has(path)) return;
    try {
      await writeFile(join(input.staging, path), bytes, { flag: 'wx', mode: 0o644 });
    } catch (error) {
      // A different worker may have written these content-addressed bytes.
      if (!hasCode(error, 'EEXIST')) throw error;
    }
    dependencies.add(path);
  }
  const readAdvisory = store.readAdvisory.bind(store);
  const context = input.cache === undefined ? undefined : {
    session, options, cache: input.cache, blocks: new ProjectionBlocks(input.cache), readAdvisory,
  };
  for (const subject of input.subjects) {
    if (context !== undefined) {
      await spoolCachedProjection(subject, context);
      continue;
    }
    const snapshot = await session.read(subject).catch(error => {
      if (!hasCode(error, 'ENOENT')) throw error;
      return undefined;
    });
    if (snapshot === undefined) continue;
    const { report, contents, revision } = snapshot;
    const projection = metricProjection(report);
    const row = projectCommitSummary(report, revision, projection);
    const dependency = await writeDependencies(report);
    const asset = inspectionAsset(report, options, dependency, projection);
    paths.add(asset.inspection);
    await writeFile(join(input.spool, subject.id), serialize(asset));
    prepared.push({ row, contents });
    Atomics.add(input.done, 0, 1);
  }
  return { prepared, paths: paths.snapshot(), dependencies: [...dependencies] };

  async function spoolCachedProjection(subject: Subject, context: Parameters<typeof prepareProjection>[1]): Promise<void> {
    const current = await prepareProjection(subject, context).catch(error => {
      if (!hasCode(error, 'ENOENT')) throw error;
      return undefined;
    });
    if (current === undefined) return;
    const { row, paths: local, contents, signature, bytes, load } = current;
    for (const [name, bytes] of current.dependencies ?? []) await writeDependency(name, bytes);
    collectProjectedPaths(paths, local);
    await writeFile(join(input.spool, subject.id), serialize({
      sha: row.sha, paths: local, records: serialize(await load(local, bytes)),
    }));
    prepared.push({ row, contents, signature });
    Atomics.add(input.done, 0, 1);
  }

  async function writeDependencies(report: Parameters<typeof loadDependencyAsset>[0]): Promise<string | undefined> {
    const products = report.pluginData?.products;
    const inventory = products?.[dependencyAdvisories.id] === undefined ? products?.[licenseDependencyInventory] : undefined;
    let dependency = inventory && unchangedInventories.get(inventory);
    if (dependency === undefined) {
      const file = await loadDependencyAsset(report, readAdvisory);
      if (file !== undefined) {
        dependency = file.path;
        for (const [name, bytes] of file.files) await writeDependency(name, bytes);
        if (inventory) unchangedInventories.set(inventory, dependency);
      }
    }
    return dependency;
  }
}

const input = workerData as ExportWorkerInput;
try {
  parentPort!.postMessage(await prepare(input));
} finally {
  input.lookup.close();
}
