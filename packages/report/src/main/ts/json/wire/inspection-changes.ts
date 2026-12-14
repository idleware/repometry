import { isInspectionPathKey, isInspectionRecord } from './inspection-records.js';
import type { InspectionRecords } from './inspection-records.js';

const pathFields = new Set(['m', 'd', 'f', 'x', 'c', 'g', 'go', 'xo']);

/**
 * Path rows are full records in frames. In a change, null removes just one field. `candidates`, when given, holds every
 * key whose record may differ; the others are known to be equal, and the result is the same as without it.
 */
export function recordChanges(previous: InspectionRecords, current: InspectionRecords,
  stringify: (value: unknown) => string | undefined = JSON.stringify, candidates?: ReadonlySet<string>): {
  set: InspectionRecords; drop: readonly string[];
} {
  const set: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(current)) {
    if (candidates !== undefined && !candidates.has(key)) continue;
    const before = previous[key];
    if (isInspectionPathKey(key) && isInspectionRecord(value) && isInspectionRecord(before)) {
      const fields = fieldChanges(before, value, stringify);
      if (fields) set[key] = fields;
    } else if (changed(before, value, stringify)) {
      set[key] = value;
    }
  }
  const drop = Object.keys(previous).filter(key => (candidates === undefined || candidates.has(key)) && !Object.hasOwn(current, key));
  return { set, drop };
}

/** The fields of a path record that differ, with null for each one removed; undefined when none does. */
function fieldChanges(before: Record<string, unknown>, after: Record<string, unknown>,
  stringify: (value: unknown) => string | undefined): Record<string, unknown> | undefined {
  const fields: Record<string, unknown> = {};
  for (const [field, next] of Object.entries(after)) if (changed(before[field], next, stringify)) fields[field] = next;
  for (const field of Object.keys(before)) if (!Object.hasOwn(after, field)) fields[field] = null;
  return Object.keys(fields).length ? fields : undefined;
}

function changed(before: unknown, after: unknown, stringify: (value: unknown) => string | undefined): boolean {
  return before !== after && stringify(before) !== stringify(after);
}

export function applyInspectionChanges(records: Record<string, unknown>, set: InspectionRecords,
  drop: readonly string[] | undefined, fieldChanges: boolean): void {
  for (const key of drop ?? []) {
    if (!Object.hasOwn(records, key) || Object.hasOwn(set, key)) throw new Error('Invalid inspection deletion');
    delete records[key];
  }
  for (const [key, value] of Object.entries(set)) {
    records[key] = fieldChanges && isInspectionPathKey(key) ? applyPathChange(records[key], value) : value;
  }
}

function applyPathChange(previous: unknown, change: unknown): Record<string, unknown> {
  if (!isInspectionRecord(change) || !Object.keys(change).length) throw new Error('Invalid inspection field change');
  if (previous !== undefined && !isInspectionRecord(previous)) throw new Error('Invalid inspection path record');
  const fields = { ...previous };
  for (const [name, value] of Object.entries(change)) {
    if (!pathFields.has(name)) throw new Error('Invalid inspection path field');
    if (value !== null) fields[name] = value;
    else if (!Object.hasOwn(fields, name)) throw new Error('Invalid inspection field deletion');
    else delete fields[name];
  }
  if (!Object.keys(fields).length) throw new Error('Invalid empty inspection path record');
  return fields;
}
