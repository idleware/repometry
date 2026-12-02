import { applyInspectionChanges } from './inspection-changes.js';
import { packJson } from './compact-json.js';
import { InspectionPaths, inspectionPathIndex, inspectionPathRoute } from './inspection-path-index.js';
import { inspectionRecords, isInspectionRecord, restoreInspection } from './inspection-records.js';
import type { InspectionRecords } from './inspection-records.js';
import type { InspectionAsset } from './inspection-details-model.js';
import { inspectionSectionsRoute, readInspectionSections } from './inspection-sections.js';
import { inspectionStringsRoute, readInspectionStrings, unpackInspectionJson } from './inspection-strings.js';

export const inspectionDeltaSchema = 'urn:repometry:schema:viewer-inspection:4';
const directoryDeltaSchema = 'urn:repometry:schema:viewer-inspection:3';
const wholePathDeltaSchema = 'urn:repometry:schema:viewer-inspection:2';
const schemas = [wholePathDeltaSchema, directoryDeltaSchema, inspectionDeltaSchema] as const;
export const maxInspectionLinks = 16;
const inspectionRoute = /^(details|inspection)\/([a-f0-9]{40}|[a-f0-9]{64})-[a-f0-9]{64}\.json$/;

type InspectionFile = {
  readonly schema: typeof schemas[number];
  readonly sha: string;
  readonly index: string;
  readonly set: InspectionRecords;
  readonly chain?: readonly string[];
  readonly drop?: readonly string[];
};

type ChangeReference = { readonly chain: readonly string[]; readonly drop: readonly string[] };

export function packedInspectionFile(sha: string, index: string, set: InspectionRecords, change?: ChangeReference) {
  return packJson({ schema: inspectionDeltaSchema, sha, index, ...change, set });
}

export function inspectionFile(sha: string, index: string, set: InspectionRecords, change?: ChangeReference): string {
  return JSON.stringify(packedInspectionFile(sha, index, set, change)) + '\n';
}

export function localInspectionFile(asset: InspectionAsset): string {
  const index = inspectionPathIndex([asset]);
  return inspectionFile(asset.sha, index, inspectionRecords(asset, new InspectionPaths(index)));
}

function parseFile(path: string, file: unknown): InspectionFile {
  const route = inspectionRoute.exec(path);
  if (!route || !isInspectionRecord(file) || file.sha !== route[2]
    || typeof file.sha !== 'string' || typeof file.index !== 'string' || !isInspectionRecord(file.set)) {
    throw new Error('Invalid inspection asset');
  }
  const { sha, index, set, chain, drop } = file;
  const schema = schemas.find(schema => schema === file.schema);
  if (schema === undefined) throw new Error('Invalid inspection schema');
  if (route[1] === 'details' && !inspectionPathRoute.test(index)) throw new Error('Invalid inspection index reference');
  if (chain === undefined && drop === undefined) return { sha, index, set, schema };
  if (route[1] !== 'details' || !Array.isArray(chain) || chain.length === 0 || chain.length > maxInspectionLinks
    || !chain.every(link => typeof link === 'string' && link.startsWith('details/') && inspectionRoute.test(link))
    || !Array.isArray(drop) || !drop.every(key => typeof key === 'string') || new Set(drop).size !== drop.length) {
    throw new Error('Invalid inspection change');
  }
  if (new Set([path, ...chain]).size !== chain.length + 1) throw new Error('Circular inspection changes');
  return { sha, index, set, schema, chain, drop };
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
  const sharedStrings = cached(async path => {
    if (!inspectionStringsRoute.test(path)) throw new Error('Invalid inspection strings route');
    return readInspectionStrings(await read(path));
  });
  const files = cached(async path => {
    if (!inspectionRoute.test(path)) throw new Error('Invalid inspection route');
    return parseFile(path, await unpackInspectionJson(JSON.parse(await read(path)), sharedStrings));
  });
  const indexes = cached(async path => {
    if (!inspectionPathRoute.test(path)) throw new Error('Invalid inspection index route');
    return new InspectionPaths(await read(path));
  });
  const sharedSections = cached(async path => {
    if (!inspectionSectionsRoute.test(path)) throw new Error('Invalid inspection sections route');
    return readInspectionSections(await read(path));
  });
  return async path => {
    const first = await files(path);
    const chain = first.chain ?? [];
    const deriveDirectories = first.schema !== wholePathDeltaSchema;
    const fieldChanges = first.schema === inspectionDeltaSchema;
    const ownSections = deriveDirectories && chain.length === 0 && typeof first.set.sections === 'string'
      ? sharedSections(first.set.sections) : undefined;
    const [paths, ancestors, frameSections] = await Promise.all([
      path.startsWith('inspection/') ? new InspectionPaths(first.index) : indexes(first.index),
      Promise.all(chain.map(files)),
      ownSections,
    ]);
    for (const [position, ancestor] of ancestors.entries()) {
      if (ancestor.index !== first.index || ancestor.schema !== first.schema) throw new Error('Inspection index changed within a chain');
      const prefix = ancestor.chain ?? [];
      if (prefix.length !== position || prefix.some((link, index) => link !== chain[index])) {
        throw new Error('Inconsistent inspection change chain');
      }
    }
    const records: Record<string, unknown> = Object.create(null);
    for (const next of [...ancestors, first]) applyInspectionChanges(records, next.set, next.drop, fieldChanges && next.chain !== undefined);
    if (deriveDirectories && records.sections !== undefined) {
      if (typeof records.sections !== 'string') throw new Error('Invalid inspection sections reference');
      const shared = frameSections ?? await sharedSections(records.sections);
      for (const [key, value] of Object.entries(shared)) {
        if (Object.hasOwn(records, key)) throw new Error('Duplicate inspection section');
        records[key] = value;
      }
    }
    return restoreInspection(first.sha, records, paths, deriveDirectories, fieldChanges);
  };
}
