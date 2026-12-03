import { unpackJson } from './compact-json.js';
import type { InspectionRecords } from './inspection-records.js';
import { isInspectionRecord } from './inspection-records.js';

export const inspectionSectionsSchema = 'urn:repometry:schema:viewer-inspection-sections:1';
export const inspectionSectionsRoute = /^details\/sections-[a-f0-9]{64}\.json$/;

const sectionNames = new Set(['inspection.profile', 'inspection.components', 'metrics.catalog', 'metrics.languages']);

export function sharedInspectionSections(records: InspectionRecords): InspectionRecords {
  return Object.fromEntries(Object.entries(records).filter(([key]) => sectionNames.has(key)));
}

export function withSharedInspectionSections(records: InspectionRecords, path: string): InspectionRecords {
  return { ...Object.fromEntries(Object.entries(records).filter(([key]) => !sectionNames.has(key))), sections: path };
}

export function readInspectionSections(text: string): InspectionRecords {
  const data = unpackJson(JSON.parse(text));
  if (!isInspectionRecord(data) || data.schema !== inspectionSectionsSchema || !isInspectionRecord(data.sections)) {
    throw new Error('Invalid inspection sections');
  }
  if (!Object.keys(data.sections).every(key => sectionNames.has(key))) throw new Error('Invalid shared inspection section');
  return data.sections;
}
