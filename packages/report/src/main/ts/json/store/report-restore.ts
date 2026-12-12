import { isRecord } from '@repometry/core/internal/model/plugin-data.js';
import { readTree, rowExpander } from './report-directory.js';
import type { ObjectSource, Row } from './report-objects.js';
import { mapParts } from './report-parts.js';

/** Rebuilds the exact report a commit record was split from. */
export async function rebuildReport(stored: unknown, source: ObjectSource, verify = false,
  measurementGroups?: (readonly Row[])[]): Promise<Readonly<Record<string, unknown>>> {
  if (!isRecord(stored) || typeof stored.profile !== 'string' || typeof stored.tree !== 'string' || !isRecord(stored.report)) {
    throw new Error('Invalid stored report');
  }
  if (stored.products !== undefined && !isRecord(stored.products)) throw new Error('Invalid stored report products');
  const products = Object.entries(stored.products ?? {});
  const ids = products.map(([slot, id]) => {
    if (!slot.startsWith('products/') || typeof id !== 'string') throw new Error('Invalid stored report product');
    return id;
  });
  const [[profile, ...rows], files] = await Promise.all([source.read([stored.profile, ...ids], verify), readTree(stored.tree, source, verify)]);
  const shared = new Map(products.map(([slot], index) => [slot, rows[index]]));
  const config = isRecord(profile) ? profile.appliedConfig : undefined;
  if (!isRecord(profile) || !isRecord(config)) throw new Error('Invalid stored report profile');
  const catalog = isRecord(profile.catalog) ? profile.catalog : {};
  const expand = rowExpander(files, source.rowsWithPath, measurementGroups);
  return mapParts(stored.report, {
    list: (slot, entries) => shared.has(slot) ? shared.get(slot) : expand(slot, entries),
    config: value => ({ ...config, ...(isRecord(value) ? value : {}) }),
    definitions: () => profile.definitions,
    catalog: (key, value) => Object.hasOwn(catalog, key) ? catalog[key] : value,
  });
}
