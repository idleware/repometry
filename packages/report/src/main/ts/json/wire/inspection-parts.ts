import { isInspectionPathKey, isInspectionRecord } from './inspection-records.js';
import type { InspectionRecords } from './inspection-records.js';

export const inspectionRowsSchema = 'urn:repometry:schema:viewer-inspection-rows:1';
export const inspectionRowsRoute = /^details\/rows-[a-f0-9]{64}\.json$/;

export function readInspectionRows(value: unknown): InspectionRecords {
  if (!isInspectionRecord(value) || value.schema !== inspectionRowsSchema || !isInspectionRecord(value.rows)
    || !Object.entries(value.rows).every(([key, row]) => isInspectionPathKey(key) && isInspectionRecord(row))) {
    throw new Error('Invalid inspection rows');
  }
  return value.rows;
}
