import { digest } from '@repometry/core/internal/model/snapshot.js';
import { dependencyDetails } from '../../json/projections/dependencies.js';
import type { Report } from '../../json/validation/report.js';
import { packJson } from '../../json/wire/compact-json.js';

export const dependencyAssetRoute = /^dependencies\/([a-f0-9]{40}|[a-f0-9]{64})-[a-f0-9]{64}\.json$/;

export function dependencyAssetFile(report: Report): { readonly path: string; readonly bytes: Buffer } | undefined {
  const asset = dependencyDetails(report);
  if (asset === undefined) return undefined;
  const data = JSON.stringify(packJson(asset)) + '\n';
  return { path: `dependencies/${asset.sha}-${digest(data)}.json`, bytes: Buffer.from(data) };
}
