import { inspectionPathRoute } from './inspection-path-index.js';
import { inspectionRowsRoute } from './inspection-parts.js';
import { isInspectionPathKey, isInspectionRecord } from './inspection-records.js';
import type { InspectionRecords, InspectionRecordVersion } from './inspection-records.js';

export const inspectionDeltaSchema = 'urn:repometry:schema:viewer-inspection:5';
const schemas: Readonly<Record<string, InspectionRecordVersion>> = {
  'urn:repometry:schema:viewer-inspection:2': 2,
  'urn:repometry:schema:viewer-inspection:3': 3,
  'urn:repometry:schema:viewer-inspection:4': 4,
  [inspectionDeltaSchema]: 5,
};
export const maxInspectionLinks = 16;
export const inspectionRoute = /^(details|inspection)\/([a-f0-9]{40}|[a-f0-9]{64})-([a-f0-9]{64})\.json$/;

type InspectionFile = {
  readonly version: InspectionRecordVersion;
  readonly sha: string;
  readonly index: string;
  readonly set: InspectionRecords;
  readonly parts?: readonly string[];
  readonly chain?: readonly string[];
  readonly drop?: readonly string[];
};

export function parseInspectionFile(path: string, file: unknown): InspectionFile {
  const route = inspectionRoute.exec(path);
  if (!route || !isInspectionRecord(file)) throw new Error('Invalid inspection asset');
  if (typeof file.sha !== 'string' || file.sha !== route[2] || typeof file.index !== 'string' || !isInspectionRecord(file.set)) {
    throw new Error('Invalid inspection asset');
  }
  const { sha, index, set, chain, drop } = file;
  const version = typeof file.schema === 'string' && Object.hasOwn(schemas, file.schema) ? schemas[file.schema] : undefined;
  if (version === undefined) throw new Error('Invalid inspection schema');
  const detail = route[1] === 'details';
  if (detail && !inspectionPathRoute.test(index)) throw new Error('Invalid inspection index reference');
  const parts = parseParts(file.parts, set, version, detail, chain);
  if (chain === undefined && drop === undefined) return { sha, index, set, version, ...(parts === undefined ? {} : { parts }) };
  if (!detail) throw new Error('Invalid inspection change');
  return { sha, index, set, version, ...parseChange(path, chain, drop) };
}

function parseParts(parts: unknown, records: InspectionRecords, version: InspectionRecordVersion, detail: boolean,
  chain: unknown): readonly string[] | undefined {
  if (parts === undefined) return undefined;
  if (version < 5 || !detail || chain !== undefined) throw new Error('Invalid inspection parts');
  if (!Array.isArray(parts) || parts.length === 0 || !parts.every(isPartsRoute)) throw new Error('Invalid inspection parts');
  if (new Set(parts).size !== parts.length || Object.keys(records).some(isInspectionPathKey)) throw new Error('Invalid inspection parts');
  return parts;
}

function isPartsRoute(path: unknown): path is string {
  return typeof path === 'string' && inspectionRowsRoute.test(path);
}

function parseChange(path: string, chain: unknown, drop: unknown): { chain: string[]; drop: string[] } {
  if (!Array.isArray(chain) || chain.length === 0 || chain.length > maxInspectionLinks) throw new Error('Invalid inspection change');
  if (!chain.every(isChangeRoute) || !Array.isArray(drop) || !drop.every((key): key is string => typeof key === 'string')
    || new Set(drop).size !== drop.length) {
    throw new Error('Invalid inspection change');
  }
  if (new Set([path, ...chain]).size !== chain.length + 1) throw new Error('Circular inspection changes');
  return { chain, drop };
}

function isChangeRoute(path: unknown): path is string {
  return typeof path === 'string' && path.startsWith('details/') && inspectionRoute.test(path);
}
