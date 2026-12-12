import { digest } from '@repometry/core/internal/model/snapshot.js';
import { type recordChanges } from '../../json/wire/inspection-changes.js';
import { type InspectionRecords } from '../../json/wire/inspection-records.js';
import { packJson } from '../../json/wire/compact-json.js';
import {
  inspectionSectionsSchema, sharedInspectionSections, withSharedInspectionSections,
} from '../../json/wire/inspection-sections.js';

export type WriteViewerAsset = (name: string, bytes: Buffer) => void | Promise<void>;

export interface InspectionDraft {
  readonly sha: string;
  readonly records: InspectionRecords;
  readonly changes?: ReturnType<typeof recordChanges> & { readonly base: string };
}

export async function shareSections(records: InspectionRecords, written: Set<string>, write: WriteViewerAsset): Promise<InspectionRecords> {
  const sections = sharedInspectionSections(records);
  if (!Object.keys(sections).length) return records;
  const text = JSON.stringify(packJson({ schema: inspectionSectionsSchema, sections })) + '\n';
  const path = 'details/sections-' + digest(text) + '.json';
  if (!written.has(path)) {
    await write(path, Buffer.from(text));
    written.add(path);
  }
  return withSharedInspectionSections(records, path);
}
