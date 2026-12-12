import { isRecord } from '@repometry/core/internal/model/plugin-data.js';

interface Parts {
  /** A list whose rows may name a file, under the slot its rows take in file objects. */
  list(slot: string, rows: unknown): unknown;
  config(value: unknown): unknown;
  definitions(value: unknown): unknown;
  /** A plugin catalog entry: everything in plugin data besides products and inventory. */
  catalog(key: string, value: unknown): unknown;
}

/** The one place that knows which parts of a report are per file, per profile or per commit. */
export function mapParts(report: Readonly<Record<string, unknown>>, parts: Parts): Record<string, unknown> {
  return mapEntries(report, (key, value) => {
    switch (key) {
      case 'appliedConfig': return parts.config(value);
      case 'definitions': return parts.definitions(value);
      case 'measurements':
      case 'diagnostics':
      case 'findings':
      case 'ruleSkips': return parts.list(key, value);
      case 'pluginData': return isRecord(value) ? mapEntries(value, (name, item) => mapPluginPart(name, item, parts)) : value;
      default: return value;
    }
  });
}

function mapPluginPart(name: string, item: unknown, parts: Parts): unknown {
  if (name === 'products') return isRecord(item) ? mapEntries(item, (contract, rows) => parts.list(`products/${contract}`, rows)) : item;
  return name === 'inventory' ? parts.list(name, item) : parts.catalog(name, item);
}

export function mapEntries(value: Readonly<Record<string, unknown>>, map: (key: string, item: unknown) => unknown): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, map(key, item)]));
}
