import { inspectionColumnValues } from './inspection-columns.js';
import { applyInspectionChanges } from './inspection-changes.js';
import { isInspectionRecord } from './inspection-records.js';

export const inspectionPagesSchema = 'urn:repometry:schema:viewer-inspection:6';
export const inspectionPageRoute = /^details\/page-[a-f0-9]{64}\.gz$/;

export async function readPage(bytes: Uint8Array) {
  const stream = new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new DecompressionStream('gzip'));
  const value: unknown = JSON.parse(await new Response(stream).text());
  if (!Array.isArray(value) || value.length !== 3 || !Array.isArray(value[0]) || !Array.isArray(value[2])
    || value[2].length > 256) throw new Error('Invalid inspection page');
  const [keys, columns, events] = value;
  const rows = inspectionColumnValues(columns);
  if (rows.length !== keys.length || !keys.every(key => typeof key === 'string')
    || new Set(keys).size !== keys.length) throw new Error('Invalid inspection page keys');
  const base = Object.fromEntries(keys.map((key, index) => [key, rows[index]]));
  return (end: number) => {
    if (!Number.isInteger(end) || end < 0 || end > events.length) throw new Error('Invalid inspection cursor');
    const records = Object.assign(Object.create(null), base);
    for (const event of events.slice(0, end)) {
      if (!Array.isArray(event) || !isInspectionRecord(event[0]) || !Array.isArray(event[1])
        || !event[1].every(key => typeof key === 'string')) throw new Error('Invalid inspection event');
      applyInspectionChanges(records, event[0], event[1], true);
    }
    return records as Record<string, unknown>;
  };
}
