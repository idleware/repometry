import { packJson, unpackJson } from './compact-json.js';
import { InspectionPaths, inspectionPathIndex, inspectionPathRoute } from './inspection-path-index.js';
import { inspectionRecords, isInspectionRecord, restoreInspection } from './inspection-records.js';
import type { InspectionRecords } from './inspection-records.js';
import type { InspectionAsset } from './inspection-details-model.js';

export const inspectionDeltaSchema = 'urn:repometry:schema:viewer-inspection:2';
export const maxInspectionLinks = 16;
const inspectionRoute = /^(details|inspection)\/([a-f0-9]{40}|[a-f0-9]{64})-[a-f0-9]{64}\.json$/;

type InspectionFile = {
  readonly sha: string;
  readonly index: string;
  readonly set: InspectionRecords;
  readonly chain?: readonly string[];
  readonly drop?: readonly string[];
};

export function inspectionFile(sha: string, index: string, set: InspectionRecords,
  change?: { readonly chain: readonly string[]; readonly drop: readonly string[] }): string {
  return JSON.stringify(packJson({ schema: inspectionDeltaSchema, sha, index, ...change, set })) + '\n';
}

export function localInspectionFile(asset: InspectionAsset): string {
  const index = inspectionPathIndex([asset]);
  return inspectionFile(asset.sha, index, inspectionRecords(asset, new InspectionPaths(index)));
}

export function recordChanges(previous: InspectionRecords, current: InspectionRecords) {
  const set = Object.fromEntries(Object.entries(current).filter(([key, value]) =>
    !Object.hasOwn(previous, key) || JSON.stringify(previous[key]) !== JSON.stringify(value)));
  const drop = Object.keys(previous).filter(key => !Object.hasOwn(current, key));
  return { set, drop };
}

function parseFile(path: string, text: string): InspectionFile {
  const route = inspectionRoute.exec(path);
  const file = unpackJson(JSON.parse(text));
  if (!route || !isInspectionRecord(file) || file.schema !== inspectionDeltaSchema || file.sha !== route[2]
    || typeof file.sha !== 'string' || typeof file.index !== 'string' || !isInspectionRecord(file.set)) {
    throw new Error('Invalid inspection asset');
  }
  const { sha, index, set, chain, drop } = file;
  if (route[1] === 'details' && !inspectionPathRoute.test(index)) throw new Error('Invalid inspection index reference');
  if (chain === undefined && drop === undefined) return { sha, index, set };
  if (route[1] !== 'details' || !Array.isArray(chain) || chain.length === 0 || chain.length > maxInspectionLinks
    || !chain.every(link => typeof link === 'string' && link.startsWith('details/') && inspectionRoute.test(link))
    || !Array.isArray(drop) || !drop.every(key => typeof key === 'string') || new Set(drop).size !== drop.length) {
    throw new Error('Invalid inspection change');
  }
  if (new Set([path, ...chain]).size !== chain.length + 1) throw new Error('Circular inspection changes');
  return { sha, index, set, chain, drop };
}

/** A cache per report session shares fetches and leaves failed reads retryable. */
function cached<T>(load: (path: string) => Promise<T>): (path: string) => Promise<T> {
  const pending = new Map<string, Promise<T>>();
  return path => {
    let result = pending.get(path);
    if (result === undefined) {
      result = load(path).catch((error: unknown) => {
        pending.delete(path);
        throw error;
      });
      pending.set(path, result);
    }
    return result;
  };
}

export function inspectionDecoder(load: (path: string) => Promise<string | undefined>): (path: string) => Promise<InspectionAsset> {
  async function read(path: string): Promise<string> {
    const text = await load(path);
    if (text === undefined) throw new Error('Inspection asset is unavailable');
    return text;
  }
  const files = cached(async path => {
    if (!inspectionRoute.test(path)) throw new Error('Invalid inspection route');
    return parseFile(path, await read(path));
  });
  const indexes = cached(async path => {
    if (!inspectionPathRoute.test(path)) throw new Error('Invalid inspection index route');
    return new InspectionPaths(await read(path));
  });
  return async path => {
    const first = await files(path);
    const chain = first.chain ?? [];
    const [paths, ancestors] = await Promise.all([
      path.startsWith('inspection/') ? new InspectionPaths(first.index) : indexes(first.index),
      Promise.all(chain.map(files)),
    ]);
    for (const [position, ancestor] of ancestors.entries()) {
      if (ancestor.index !== first.index) throw new Error('Inspection index changed within a chain');
      const prefix = ancestor.chain ?? [];
      if (prefix.length !== position || prefix.some((link, index) => link !== chain[index])) {
        throw new Error('Inconsistent inspection change chain');
      }
    }
    const records: Record<string, unknown> = Object.create(null);
    for (const next of [...ancestors, first]) {
      for (const key of next.drop ?? []) {
        if (!Object.hasOwn(records, key) || Object.hasOwn(next.set, key)) throw new Error('Invalid inspection deletion');
        delete records[key];
      }
      Object.assign(records, next.set);
    }
    return restoreInspection(first.sha, records, paths);
  };
}
