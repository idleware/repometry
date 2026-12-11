import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { deserialize, serialize } from 'node:v8';
import { parentPort, workerData } from 'node:worker_threads';
import { hasCode } from '@repometry/report/internal/json/store/directory.js';
import { recordChanges } from '@repometry/report/internal/json/wire/inspection-changes.js';
import type { InspectionAsset } from '@repometry/report/internal/json/wire/inspection-details-model.js';
import { InspectionPaths } from '@repometry/report/internal/json/wire/inspection-path-index.js';
import { inspectionRecords } from '@repometry/report/internal/json/wire/inspection-records.js';
import type { InspectionRecords } from '@repometry/report/internal/json/wire/inspection-records.js';
import { reindexInspectionRecords } from './projection-paths.js';
import type { ProjectedPaths } from './projection-paths.js';
import { shareSections } from './inspection-assets.js';
import type { InspectionDraft } from './inspection-assets.js';

export interface RecordWorkerInput {
  readonly shas: readonly string[];
  readonly pathIndex: string;
  readonly staging: string;
  readonly raw: string;
  readonly spool: string;
  readonly projected: boolean;
  /** Commits written so far, shared by every worker. */
  readonly done: Int32Array;
}

async function prepare({ shas, pathIndex, staging, raw, spool, projected, done }: RecordWorkerInput) {
  const paths = new InspectionPaths(pathIndex);
  const sections = new Set<string>();
  const assets = new Set<string>();
  let previous: Pick<InspectionDraft, 'sha' | 'records'> | undefined;
  // Every immutable record is compared with up to two adjacent records.
  const serializedFields = new WeakMap<object, string>();
  function stringify(value: unknown): string | undefined {
    if (typeof value !== 'object' || value === null) return JSON.stringify(value);
    const cached = serializedFields.get(value);
    if (cached !== undefined) return cached;
    const text = JSON.stringify(value);
    if (text !== undefined) serializedFields.set(value, text);
    return text;
  }
  async function writeSection(name: string, bytes: Buffer) {
    try {
      await writeFile(join(staging, name), bytes, { flag: 'wx', mode: 0o644 });
    } catch (error) {
      if (!hasCode(error, 'EEXIST')) throw error;
    }
    assets.add(name);
  }
  for (const sha of shas) {
    const value = deserialize(await readFile(join(raw, sha))) as InspectionAsset | {
      sha: string; records: Buffer; paths: ProjectedPaths;
    };
    if (value.sha !== sha) throw new Error(`Inspection spool revision mismatch: ${sha}`);
    const local = projected && 'records' in value
      ? reindexInspectionRecords(deserialize(value.records) as InspectionRecords, value.paths.map(([path, directory]) => paths.id(path, directory)))
      : inspectionRecords(value as InspectionAsset, paths);
    const records = await shareSections(local, sections, writeSection);
    const changes = previous && { base: previous.sha, ...recordChanges(previous.records, records, stringify) };
    const draft: InspectionDraft = { sha, records, changes };
    await writeFile(join(spool, sha), serialize(draft));
    previous = { sha, records };
    Atomics.add(done, 0, 1);
  }
  return assets;
}

parentPort!.postMessage(await prepare(workerData as RecordWorkerInput));
