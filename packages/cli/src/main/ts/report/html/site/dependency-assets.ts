import { digest } from '@repometry/core/internal/model/snapshot.js';
import { dependencyDetails } from '@repometry/report/internal/json/projections/dependencies.js';
import type { Report, ReportReader } from '@repometry/report/internal/json/validation/report.js';
import { encodeDependencyAsset } from '@repometry/report/internal/json/wire/dependency-table.js';
import { reportAdvisories, reportAdvisoryRecords } from '@repometry/core/internal/model/dependency-advisory.js';
import type { AdvisoryRecord } from '@repometry/core/internal/model/dependency-advisory.js';

/** An inventory's index and the parts it lists share one content-addressed folder. */
export const dependencyAssetRoute = /^dependencies\/[a-f0-9]{64}\.tsv$/;

/** The index the inspection names, and every file it needs: the index itself and its parts, by path. */
export interface DependencyAssetFiles {
  readonly path: string;
  readonly files: ReadonlyMap<string, Buffer>;
}

export function dependencyAssetFiles(report: Report, records?: ReadonlyMap<string, AdvisoryRecord>): DependencyAssetFiles | undefined {
  const asset = dependencyDetails(report, records);
  if (asset === undefined) return undefined;
  const { index, parts } = encodeDependencyAsset(asset, digest);
  const path = `dependencies/${digest(index)}.tsv`;
  const files = new Map([[path, Buffer.from(index)]]);
  for (const [name, text] of parts) files.set(`dependencies/${name}.tsv`, Buffer.from(text));
  return { path, files };
}

export async function loadDependencyAsset(report: Report, read?: ReportReader['readAdvisory']): Promise<DependencyAssetFiles | undefined> {
  const scan = reportAdvisories(report.pluginData?.products);
  if (scan?.state !== 'checked' || !scan.links.length) return dependencyAssetFiles(report);
  const records = new Map(reportAdvisoryRecords(report.pluginData?.products)?.map(record => [record.id, record]));
  const ids = new Set(scan.links.flatMap(({ ids }) => ids));
  for (const id of ids) {
    if (records.has(id)) continue;
    const record = await read?.(id);
    if (record === undefined) throw new Error('Missing advisory record ' + id);
    records.set(id, record);
  }
  return dependencyAssetFiles(report, records);
}
