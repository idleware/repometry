import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import { isRecord } from '@repometry/core/internal/model/plugin-data.js';
import type { ObjectSource } from './report-tree.js';

export const compactStoreSchema = 'urn:repometry:schema:report-store:4';
const maxFrameBytes = 16 * 1024 * 1024;
const orderFields = ['measurements', 'diagnostics', 'findings', 'ruleSkips'] as const;

export function objectContents(id: string, text: string): string | Uint8Array {
  return id.endsWith('z') ? zstdCompressSync(text) : text;
}

export function plainObjectBytes(id: string, bytes: Uint8Array): Uint8Array {
  return id.endsWith('z') ? zstdDecompressSync(bytes, { maxOutputLength: maxFrameBytes }) : bytes;
}

function decodeOrder(rows: unknown): unknown[] {
  if (!Array.isArray(rows)) throw new Error('Invalid stored row order');
  let end = 0;
  return rows.map((row: unknown) => {
    if (isRecord(row)) return row;
    const [gap, count] = Array.isArray(row) && row.length === 2 ? row as unknown[] : [row, 1];
    if (typeof gap !== 'number' || !Number.isSafeInteger(gap) || typeof count !== 'number' ||
      !Number.isSafeInteger(count) || count < 1) throw new Error('Invalid stored run');
    const start = end + gap;
    end = start + count;
    if (start < 0 || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)) throw new Error('Invalid stored run bounds');
    return [start, count];
  });
}

export async function expandOrder(body: Readonly<Record<string, unknown>>, objects: ObjectSource) {
  if (!isRecord(body.report)) throw new Error('Invalid stored report');
  const report = { ...body.report };
  const fields: string[] = [];
  const ids: string[] = [];
  for (const field of orderFields) {
    const value = report[field];
    if (isRecord(value) && typeof value.order === 'string') {
      fields.push(field);
      ids.push(value.order);
    }
  }
  const rows = await objects.read(ids, true);
  fields.forEach((field, i) => { report[field] = decodeOrder(rows[i]); });
  return { ...body, report };
}
