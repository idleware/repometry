import type { DataContract } from '../engine/plugin.js';
import { isRecord } from './plugin-data.js';

/** Ecosystems whose public registry publishes metadata for each package version. */
export const registryEcosystems = ['npm', 'pypi', 'cargo', 'rubygems', 'nuget', 'composer', 'hex', 'pub', 'maven', 'go', 'cran', 'cpan'] as const;
export type RegistryEcosystem = typeof registryEcosystems[number];

/** What a public registry declares for one package version. */
export interface RegistryMetadata {
  /** The SPDX expression or the declared license text. */
  readonly license?: string;
  /** Plain names. */
  readonly authors?: readonly string[];
  /** ISO 8601. */
  readonly publishedAt?: string;
}

export interface RegistryRecord extends RegistryMetadata {
  readonly ecosystem: RegistryEcosystem;
  readonly name: string;
  readonly version: string;
  readonly fetchedAt: string;
}

/** A registry license for one package row of one lockfile, by the lockfile path and the row ID the lockfile reader gives. */
export interface RegistryLicense {
  readonly path: string;
  readonly id: string;
  readonly license: string;
}

export interface RegistrySummary {
  /** Package versions with registry metadata. */
  readonly resolved: number;
  /** Package versions the registry does not know. */
  readonly notFound: number;
  /** Package versions not resolved in this run: a failed request or the time budget. */
  readonly unresolved: number;
  /** Package rows not queried: no proof of a public registry origin, no version, or no registry metadata. */
  readonly skipped: number;
  readonly reason?: string;
}

export const maxRegistryText = 256;
export const maxRegistryAuthors = 5;

export const registryLicenses: DataContract<readonly RegistryLicense[]> = {
  id: 'repometry.dependency-registry-licenses/v1',
  accepts: (value): value is readonly RegistryLicense[] => Array.isArray(value) && value.every(item => isRecord(item)
    && text(item.path) && text(item.id) && text(item.license)),
};

export const dependencyRegistry: DataContract<RegistrySummary> = {
  id: 'repometry.dependency-registry/v1',
  accepts: (value): value is RegistrySummary => isRecord(value)
    && ['resolved', 'notFound', 'unresolved', 'skipped'].every(key => count(value[key]))
    && (value.reason === undefined ? value.unresolved === 0 : text(value.reason) && value.unresolved !== 0),
};

export const dependencyRegistryRecords: DataContract<readonly RegistryRecord[]> = {
  id: 'repometry.dependency-registry-records/v1',
  accepts: (value): value is readonly RegistryRecord[] => Array.isArray(value) && value.every(isRegistryRecord),
};

export function isRegistryEcosystem(value: unknown): value is RegistryEcosystem {
  return registryEcosystems.some(ecosystem => ecosystem === value);
}

export function isRegistryDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
    && Number.isFinite(Date.parse(value));
}

export function isRegistryMetadata(value: unknown): value is RegistryMetadata {
  return isRecord(value) && (value.license === undefined || text(value.license))
    && (value.publishedAt === undefined || isRegistryDate(value.publishedAt))
    && (value.authors === undefined || Array.isArray(value.authors) && value.authors.length > 0
      && value.authors.length <= maxRegistryAuthors && value.authors.every(text));
}

export function isRegistryRecord(value: unknown): value is RegistryRecord {
  return isRegistryMetadata(value) && isRecord(value) && isRegistryEcosystem(value.ecosystem)
    && text(value.name) && text(value.version) && isRegistryDate(value.fetchedAt);
}

/**
 * The relative path of one package version's record, the same in the report store and the machine cache:
 * `<ecosystem>/<name>/<version>.json`. Undefined when a name or version cannot form a safe file name.
 */
export function registryRecordPath(ecosystem: RegistryEcosystem, name: string, version: string): string | undefined {
  const folder = fileSegment(name);
  const file = fileSegment(version);
  return folder === undefined || file === undefined ? undefined : `${ecosystem}/${folder}/${file}.json`;
}

/**
 * Keeps `a-z 0-9 . _ -`, writes an uppercase letter as `!` and its lowercase, as Go module paths do, so names that differ
 * only in case stay apart on case-insensitive file systems, and percent-encodes every other UTF-8 byte.
 */
function fileSegment(value: string): string | undefined {
  let encoded = '';
  for (const byte of Buffer.from(value, 'utf8')) {
    const char = String.fromCharCode(byte);
    if (/[a-z0-9._-]/.test(char)) encoded += char;
    else if (/[A-Z]/.test(char)) encoded += '!' + char.toLowerCase();
    else encoded += '%' + byte.toString(16).toUpperCase().padStart(2, '0');
  }
  return encoded === '' || encoded === '.' || encoded === '..' || encoded.length > 200 ? undefined : encoded;
}

export function reportRegistry(products: unknown): RegistrySummary | undefined {
  return registryProduct(products, dependencyRegistry);
}

export function reportRegistryRecords(products: unknown): readonly RegistryRecord[] | undefined {
  return registryProduct(products, dependencyRegistryRecords);
}

function registryProduct<T>(products: unknown, contract: DataContract<T>): T | undefined {
  if (!isRecord(products)) return undefined;
  const records = products[contract.id];
  const data = Array.isArray(records) && isRecord(records[0]) ? records[0].value : undefined;
  return contract.accepts(data) ? data : undefined;
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 1024 && value.trim() === value;
}

function count(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
