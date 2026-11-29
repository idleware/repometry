import type { DataContract } from '../engine/plugin.js';
import { isRecord } from './plugin-data.js';

const vendorNames = new Set(['vendor', 'third_party', 'third-party']);

export interface ForeignCodeInventory {
  readonly binaries: readonly string[];
  readonly vendored: readonly string[];
  readonly licensePaths: readonly string[];
  readonly licensedHeaders?: readonly string[];
}

export const checkedForeignCode = 'repometry.legal.foreign-code-checked/v1';
export const foreignCode: DataContract<ForeignCodeInventory> = {
  id: 'repometry.foreign-code/v1',
  accepts: (value): value is ForeignCodeInventory => isRecord(value) && strings(value.binaries)
    && strings(value.vendored) && strings(value.licensePaths) && (value.licensedHeaders === undefined || strings(value.licensedHeaders)),
};

function strings(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every(path => typeof path === 'string');
}

export function vendorDirectory(path: string): string | undefined {
  const parts = path.split('/').slice(0, -1);
  const index = parts.findIndex(part => vendorNames.has(part.toLowerCase()));
  return index < 0 ? undefined : parts.slice(0, index + 1).join('/');
}
