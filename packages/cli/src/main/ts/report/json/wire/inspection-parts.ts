import { isInspectionPathKey, isInspectionRecord } from './inspection-records.js';
import type { InspectionRecords } from './inspection-records.js';

export const inspectionRowsSchema = 'urn:repometry:schema:viewer-inspection-rows:1';
export const inspectionRowsRoute = /^details\/rows-[a-f0-9]{64}\.json$/;

const partsPerFrame = 48;
const minPartBytes = 32 * 1024;

/**
 * How many positions a part covers on average: a large frame splits into about 48 parts, a small one into fewer of at
 * least 32 KiB. An export decides it once, from its newest frame, so every frame cuts at the same positions.
 */
export function inspectionPartSpan(positions: number, records: InspectionRecords): number {
  let bytes = 0;
  for (const [key, value] of Object.entries(records)) if (isInspectionPathKey(key)) bytes += JSON.stringify(value).length;
  const parts = Math.min(partsPerFrame, Math.max(1, Math.floor(bytes / minPartBytes)));
  return Math.max(1, Math.ceil((positions + 1) / parts));
}

/** FNV-1a over the decimal position: a part ends after a position whose hash the span divides, whatever its record holds. */
function endsPart(position: number, span: number): boolean {
  const text = String(position);
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0;
  return hash % span === 0;
}

/**
 * Splits a frame's path records into runs of positions with fixed cuts, so a part whose records did not change is the
 * same part in the next frame. The other records stay in the frame.
 */
export function splitInspectionRows(records: InspectionRecords, span: number) {
  const rest: Record<string, unknown> = {};
  const positions: number[] = [];
  for (const [key, value] of Object.entries(records)) {
    if (isInspectionPathKey(key)) positions.push(Number(key));
    else rest[key] = value;
  }
  positions.sort((left, right) => left - right);
  const parts: Record<string, unknown>[] = [];
  let current: Record<string, unknown> = {};
  let empty = true;
  for (const position of positions) {
    current[position] = records[position];
    empty = false;
    if (endsPart(position, span)) {
      parts.push(current);
      current = {};
      empty = true;
    }
  }
  if (!empty) parts.push(current);
  return { rest, parts };
}

export function readInspectionRows(value: unknown): InspectionRecords {
  if (!isInspectionRecord(value) || value.schema !== inspectionRowsSchema || !isInspectionRecord(value.rows)
    || !Object.entries(value.rows).every(([key, row]) => isInspectionPathKey(key) && isInspectionRecord(row))) {
    throw new Error('Invalid inspection rows');
  }
  return value.rows;
}
