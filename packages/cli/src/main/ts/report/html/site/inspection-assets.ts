import { digest } from '@repometry/core/internal/model/snapshot.js';
import { recordChanges } from '../../json/wire/inspection-changes.js';
import { inspectionFile, maxInspectionLinks } from '../../json/wire/inspection-delta.js';
import { packJson } from '../../json/wire/compact-json.js';
import { inspectionSectionsSchema, sharedInspectionSections, withSharedInspectionSections } from '../../json/wire/inspection-sections.js';
import { InspectionPaths } from '../../json/wire/inspection-path-index.js';
import { inspectionRecords } from '../../json/wire/inspection-records.js';
import type { InspectionRecords } from '../../json/wire/inspection-records.js';
import type { InspectionAsset } from '../../json/wire/inspection-details-model.js';

export type WriteViewerAsset = (name: string, bytes: Buffer) => void | Promise<void>;

export async function writeInspectionFiles(text: string, newestFirst: Iterable<InspectionAsset> | AsyncIterable<InspectionAsset>,
  write: WriteViewerAsset): Promise<Map<string, string>> {
  const references = new Map<string, string>();
  const index = `details/paths-${digest(text)}.txt`;
  const paths = new InspectionPaths(text);

  const shared = new Set<string>();
  let previous: InspectionRecords | undefined;
  let chain: string[] = [];
  let frameBytes = 0;
  let changeBytes = 0;
  for await (const asset of newestFirst) {
    if (previous === undefined) await write(index, Buffer.from(text));
    const records = await shareSections(inspectionRecords(asset, paths), shared, write);
    let bytes: Buffer | undefined;
    if (previous !== undefined && chain.length <= maxInspectionLinks) {
      const { set, drop } = recordChanges(previous, records);
      const change = Buffer.from(inspectionFile(asset.sha, index, set, { chain, drop }));
      if (changeBytes + change.length <= frameBytes) {
        bytes = change;
        changeBytes += change.length;
      }
    }
    if (bytes === undefined) {
      bytes = Buffer.from(inspectionFile(asset.sha, index, records));
      frameBytes = bytes.length;
      changeBytes = 0;
      chain = [];
    }
    const path = `details/${asset.sha}-${digest(bytes)}.json`;
    await write(path, bytes);
    references.set(asset.sha, path);
    previous = records;
    chain.push(path);
  }
  return references;
}

async function shareSections(records: InspectionRecords, written: Set<string>, write: WriteViewerAsset): Promise<InspectionRecords> {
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
