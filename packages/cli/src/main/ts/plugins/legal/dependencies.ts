import { licenseDependencyInventory, licenseImportFormats, licenseInputSummary } from '@repometry/core/internal/model/license-evidence.js';
import type { LicenseGroupCount, LicenseImportFormat, LicenseKindCounts } from '@repometry/core/internal/model/license-evidence.js';
import { isRecord } from '@repometry/core/internal/engine/plugin.js';
import type { LockGraph, LockPackage } from '@repometry/lockparse';
import type { DataContract } from '@repometry/core/internal/engine/plugin.js';

export const maxLicenseLength = 256;

export interface Dependency {
  readonly name: string;
  readonly id?: string;
  readonly direct?: LockPackage['direct'];
  readonly source?: LockPackage['source'];
  readonly integrity?: string;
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
  readonly lockfile?: Omit<LockGraph, 'packages'>;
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
  return format && (value.unverified === undefined || value.unverified === true)
    && (value.lockfile === undefined || isLockDescription(value.lockfile, value.packages)) && value.packages.every(isDependency);
}

function isDependency(value: unknown): value is Dependency {
  if (!isRecord(value) || typeof value.name !== 'string' || !value.name) return false;
  const groups = Array.isArray(value.groups) && value.groups.every(group => typeof group === 'string' && group.length > 0);
  const declaration = optionalText(value.version) && optionalText(value.license) && (value.overlongLicense === undefined || value.overlongLicense === true);
  return groups && declaration && validRange(value.line, value.endLine)
    && optionalText(value.id) && optionalText(value.integrity)
    && (value.direct === undefined || directFlags.includes(value.direct))
    && (value.source === undefined || sourceKinds.includes(value.source));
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

const directFlags: readonly unknown[] = [true, false, 'unknown'];
const sourceKinds: readonly unknown[] = ['registry', 'git', 'path', 'url', 'unknown'];
const graphLosses: readonly unknown[] = ['edges', 'roots', 'direct', 'groups', 'licenses', 'resolution', 'integrity'];
function isLockDescription(value: unknown, packages: readonly unknown[]): boolean {
  if (!isRecord(value) || typeof value.format !== 'string' || !value.format || typeof value.ecosystem !== 'string' || !value.ecosystem
    || !Array.isArray(value.roots) || !Array.isArray(value.edges) || !Array.isArray(value.losses)) return false;
  if (!value.roots.every(root => typeof root === 'string' && root !== '') || !value.losses.every(loss => graphLosses.includes(loss))) return false;
  const ids = new Set<unknown>(value.roots);
  for (const row of packages) {
    if (!isRecord(row) || typeof row.id !== 'string' || row.id === '' || ids.has(row.id)) return false;
    ids.add(row.id);
  }
  return value.edges.every(edge => isRecord(edge) && typeof edge.from === 'string' && typeof edge.to === 'string'
    && ids.has(edge.from) && ids.has(edge.to));
}

export const legacyDependencySourcesSchema = {
  type: 'array',
  items: { type: 'object', additionalProperties: false, required: ['path', 'packages', 'groups', 'licenseKinds'],
    properties: { path: { type: 'string', minLength: 1 }, packages: { type: 'array', items: dependency }, unverified: { const: true }, format: { enum: licenseImportFormats }, groups: { type: 'array', items: group }, licenseKinds } },
} as const;

const text = { type: 'string', minLength: 1 } as const;
const nodeFields = { id: text, direct: { enum: directFlags }, source: { enum: sourceKinds }, integrity: text };
const edge = { type: 'object', additionalProperties: false, required: ['from', 'to'], properties: { from: text, to: text } } as const;
const lockfile = {
  type: 'object', additionalProperties: false, required: ['format', 'ecosystem', 'roots', 'edges', 'losses'],
  properties: { format: text, ecosystem: text, roots: { type: 'array', items: text, uniqueItems: true },
    edges: { type: 'array', items: edge }, losses: { type: 'array', items: { enum: graphLosses }, uniqueItems: true } },
} as const;

export const dependencySourcesSchema = {
  ...legacyDependencySourcesSchema,
  items: { ...legacyDependencySourcesSchema.items, properties: { ...legacyDependencySourcesSchema.items.properties,
    lockfile,
    packages: { type: 'array', items: { ...dependency, properties: { ...dependency.properties, ...nodeFields } } },
  } },
} as const;
