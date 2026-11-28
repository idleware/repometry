import { licenseImportFormats } from '@repometry/core/internal/model/license-evidence.js';
import type { LicenseImportFormat } from '@repometry/core/internal/model/license-evidence.js';
import { isRecord } from '@repometry/core/internal/engine/plugin.js';
import type { DataContract } from '@repometry/core/internal/engine/plugin.js';

export const maxLicenseLength = 256;

export interface Dependency {
  readonly name: string;
  readonly version?: string;
  readonly license?: string;
  readonly overlongLicense?: true;
  readonly dev: boolean;
  readonly line: number;
  readonly endLine: number;
}

export interface DependencySource {
  readonly path: string;
  readonly packages: readonly Dependency[];
  readonly unverified?: true;
  readonly format?: LicenseImportFormat;
}
const dependency = {
  type: 'object', additionalProperties: false, required: ['name', 'dev', 'line', 'endLine'],
  properties: {
    name: { type: 'string', minLength: 1 }, version: { type: 'string' }, license: { type: 'string' }, overlongLicense: { const: true },
    dev: { type: 'boolean' }, line: { type: 'integer', minimum: 1 }, endLine: { type: 'integer', minimum: 1 },
  },
} as const;

export const dependencySources: DataContract<readonly DependencySource[]> = {
  id: 'repometry.license-dependencies/v1',
  accepts: (value): value is readonly DependencySource[] => Array.isArray(value) && value.every(source => isRecord(source)
    && (source.format === undefined || licenseImportFormats.some(format => format === source.format))
    && (source.unverified === undefined || source.unverified === true) && typeof source.path === 'string' && source.path.length > 0 && Array.isArray(source.packages)
    && source.packages.every(item => isRecord(item) && typeof item.name === 'string' && item.name.length > 0
      && (item.version === undefined || typeof item.version === 'string') && (item.license === undefined || typeof item.license === 'string')
      && (item.overlongLicense === undefined || item.overlongLicense === true)
      && typeof item.dev === 'boolean' && typeof item.line === 'number' && Number.isSafeInteger(item.line) && item.line >= 1
      && typeof item.endLine === 'number' && Number.isSafeInteger(item.endLine) && item.endLine >= item.line)),
};

export const dependencySourcesSchema = {
  type: 'array',
  items: { type: 'object', additionalProperties: false, required: ['path', 'packages'],
    properties: { path: { type: 'string', minLength: 1 }, packages: { type: 'array', items: dependency }, unverified: { const: true }, format: { enum: licenseImportFormats } } },
} as const;
