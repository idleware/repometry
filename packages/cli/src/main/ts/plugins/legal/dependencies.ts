import { licenseDependencyInventory, licenseImportFormats, licenseInputSummary } from '@repometry/core/internal/model/license-evidence.js';
import type { LicenseGroupCount, LicenseImportFormat, LicenseKindCounts } from '@repometry/core/internal/model/license-evidence.js';
import { isRecord } from '@repometry/core/internal/engine/plugin.js';
import type { DataContract } from '@repometry/core/internal/engine/plugin.js';

export const maxLicenseLength = 256;

export interface Dependency {
  readonly name: string;
  readonly version?: string;
  readonly license?: string;
  readonly overlongLicense?: true;
  readonly groups: readonly string[];
  readonly line: number;
  readonly endLine: number;
}

export interface RawDependencySource {
  readonly path: string;
  readonly packages: readonly Dependency[];
  readonly unverified?: true;
  readonly format?: LicenseImportFormat;
}

export interface DependencySource extends RawDependencySource {
  readonly groups: readonly LicenseGroupCount[];
  readonly licenseKinds: LicenseKindCounts;
}

const count = { type: 'integer', minimum: 0 } as const;
const group = { type: 'object', additionalProperties: false, required: ['name', 'count'],
  properties: { name: { type: 'string', minLength: 1 }, count } } as const;
const licenseKinds = { type: 'object', additionalProperties: false, required: ['osi', 'other', 'unknown'],
  properties: { osi: count, other: count, unknown: count } } as const;
const dependency = {
  type: 'object', additionalProperties: false, required: ['name', 'groups', 'line', 'endLine'],
  properties: {
    name: { type: 'string', minLength: 1 }, version: { type: 'string' }, license: { type: 'string' }, overlongLicense: { const: true },
    groups: { type: 'array', items: { type: 'string', minLength: 1 }, uniqueItems: true }, line: { type: 'integer', minimum: 1 }, endLine: { type: 'integer', minimum: 1 },
  },
} as const;

export const dependencySources: DataContract<readonly DependencySource[]> = {
  id: licenseDependencyInventory,
  accepts: (value): value is readonly DependencySource[] => Array.isArray(value) && value.every(isDependencySource),
};

function isDependencySource(value: unknown): value is DependencySource {
  if (!isRecord(value) || !Array.isArray(value.packages) || !licenseInputSummary(value)) return false;
  const format = value.format === undefined || licenseImportFormats.some(format => format === value.format);
  return format && (value.unverified === undefined || value.unverified === true) && value.packages.every(isDependency);
}

function isDependency(value: unknown): value is Dependency {
  if (!isRecord(value) || typeof value.name !== 'string' || !value.name) return false;
  const groups = Array.isArray(value.groups) && value.groups.every(group => typeof group === 'string' && group.length > 0);
  const declaration = optionalText(value.version) && optionalText(value.license) && (value.overlongLicense === undefined || value.overlongLicense === true);
  return groups && declaration && validRange(value.line, value.endLine);
}

function optionalText(value: unknown): boolean {
  return value === undefined || typeof value === 'string';
}

function validRange(line: unknown, endLine: unknown): boolean {
  return isLine(line) && isLine(endLine) && endLine >= line;
}

function isLine(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

export const dependencySourcesSchema = {
  type: 'array',
  items: { type: 'object', additionalProperties: false, required: ['path', 'packages', 'groups', 'licenseKinds'],
    properties: { path: { type: 'string', minLength: 1 }, packages: { type: 'array', items: dependency }, unverified: { const: true }, format: { enum: licenseImportFormats }, groups: { type: 'array', items: group }, licenseKinds } },
} as const;
