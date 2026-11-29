import { digest } from '@repometry/core/internal/model/snapshot.js';
import { dependencyDetails } from '../../json/projections/dependencies.js';
import type { Report } from '../../json/validation/report.js';
import { encodeDependencyAsset } from '../../json/wire/dependency-table.js';

export const dependencyAssetRoute = /^dependencies\/[a-f0-9]{64}\.tsv$/;

export function dependencyAssetFile(report: Report): { readonly path: string; readonly bytes: Buffer } | undefined {
  const asset = dependencyDetails(report);
  if (asset === undefined) return undefined;
  const data = encodeDependencyAsset(asset);
  return { path: `dependencies/${digest(data)}.tsv`, bytes: Buffer.from(data) };
}
