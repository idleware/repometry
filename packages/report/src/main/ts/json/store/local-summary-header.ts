import { open } from 'node:fs/promises';
import { isRecord } from '@repometry/core/internal/engine/plugin.js';
import { needsMaintainabilityRefresh } from '../projections/commit-summary.js';
import { validateSummaryRow } from '../validation/summary-validation.js';
import { compactJsonSchema } from '../wire/compact-json.js';
import type { CommitSummary } from '../wire/summary-model.js';
import { legacyStoredReportSchema, storedReportSchema, treeStoreSchema } from './report-tree.js';

// Reports saved before objects carried the same summary header under the compact JSON schema.
const summaryHeaders = [storedReportSchema, treeStoreSchema, legacyStoredReportSchema, compactJsonSchema].map(schema => `{"schema":"${schema}","summary":`);

export async function readSummaryHeader(path: string, sha: string): Promise<CommitSummary | undefined> {
  const file = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(64 * 1024);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    return headerSummary(buffer.toString('utf8', 0, bytesRead), sha);
  } finally {
    await file.close();
  }
}

/** The summary row a saved report keeps on its first line, unless it has none or it needs recalculating. */
export function headerSummary(text: string, sha: string): CommitSummary | undefined {
  const end = text.indexOf('\n');
  if (end < 0) return undefined;
  const first = text.slice(0, end);
  if (!summaryHeaders.some(start => first.startsWith(start)) || !first.endsWith(',')) return undefined;
  const envelope: unknown = JSON.parse(first.slice(0, -1) + '}');
  if (!isRecord(envelope) || !validateSummaryRow(envelope.summary) || envelope.summary.sha !== sha
    || !envelope.summary.revision || envelope.summary.detail !== undefined) throw new Error(`Invalid report summary: ${sha}`);
  return needsMaintainabilityRefresh(envelope.summary) ? undefined : envelope.summary;
}
