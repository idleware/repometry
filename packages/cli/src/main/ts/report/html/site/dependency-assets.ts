import { digest } from '@repometry/core/internal/model/snapshot.js';
import { dependencyDetails } from '../../json/projections/dependencies.js';
import type { Report, ReportReader } from '../../json/validation/report.js';
import { encodeDependencyAsset } from '../../json/wire/dependency-table.js';
import { reportAdvisories, reportAdvisoryRecords } from '@repometry/core/internal/model/dependency-advisory.js';
import type { AdvisoryRecord } from '@repometry/core/internal/model/dependency-advisory.js';

export const dependencyAssetRoute = /^dependencies\/[a-f0-9]{64}\.tsv$/;

export function dependencyAssetFile(report: Report, records?: ReadonlyMap<string, AdvisoryRecord>): { readonly path: string; readonly bytes: Buffer } | undefined {
  const asset = dependencyDetails(report, records);
  if (asset === undefined) return undefined;
  const data = encodeDependencyAsset(asset);
  return { path: `dependencies/${digest(data)}.tsv`, bytes: Buffer.from(data) };
}

export async function loadDependencyAsset(report: Report, read?: ReportReader['readAdvisory']) {
  const scan = reportAdvisories(report.pluginData?.products);
  if (scan?.state !== 'checked' || !scan.links.length) return dependencyAssetFile(report);
  const records = new Map(reportAdvisoryRecords(report.pluginData?.products)?.map(record => [record.id, record]));
  const ids = new Set(scan.links.flatMap(({ ids }) => ids));
  for (const id of ids) {
    if (records.has(id)) continue;
    const record = await read?.(id);
    if (record === undefined) throw new Error('Missing advisory record ' + id);
    records.set(id, record);
  }
  return dependencyAssetFile(report, records);
}
