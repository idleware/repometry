import type { DataContract } from '../engine/plugin.js';
import type { Dependency, DependencySource } from './dependency-inventory.js';
import { packageUrl } from './package-url.js';
import { isRecord } from './plugin-data.js';

export const osvSource = 'osv.dev';
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,127}$/;

export interface AdvisoryReference {
  readonly id: string;
  readonly modified: string;
}

export function advisoryId(value: unknown): value is string {
  return typeof value === 'string' && idPattern.test(value);
}

export function advisoryDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value));
}

export type AdvisoryLevel = 'critical' | 'high' | 'medium' | 'low' | 'unknown';

export interface Score {
  readonly vector: string;
  readonly score: number;
}

export interface AffectedPackage {
  readonly purl: string;
  readonly fixed: readonly string[];
  readonly cvss?: Score;
}

export interface AdvisoryRecord {
  readonly id: string;
  readonly aliases: readonly string[];
  readonly published?: string;
  readonly modified: string;
  readonly summary: string;
  readonly level: AdvisoryLevel;
  readonly cvss?: Score;
  readonly affected: readonly AffectedPackage[];
  readonly reference: string;
  readonly withdrawn?: true;
}

export function advisoryLevel(score: number | undefined): AdvisoryLevel {
  if (score === undefined) return 'medium';
  if (score >= 9) return 'critical';
  if (score >= 7) return 'high';
  if (score >= 4) return 'medium';
  return score > 0 ? 'low' : 'unknown';
}

export function safeUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}

export function advisoryLabel({ id, aliases }: AdvisoryRecord): string {
  return aliases.find(alias => /^CVE-\d{4}-\d+$/i.test(alias)) ?? id;
}

function isScore(value: unknown): value is Score {
  return isRecord(value) && typeof value.vector === 'string' && value.vector.length > 0
    && typeof value.score === 'number' && Number.isFinite(value.score) && value.score >= 0 && value.score <= 10;
}

export function readAdvisoryRecord(id: string, bytes: string): AdvisoryRecord {
  const value: unknown = JSON.parse(bytes);
  if (!isAdvisoryRecord(value) || value.id !== id) throw new Error('Invalid stored advisory record');
  return value;
}

function isAdvisoryRecord(value: unknown): value is AdvisoryRecord {
  if (!isRecord(value) || !advisoryId(value.id) || !advisoryDate(value.modified)
    || (value.published !== undefined && !advisoryDate(value.published)) || typeof value.summary !== 'string' || !value.summary
    || !Array.isArray(value.aliases) || !value.aliases.every(advisoryId) || !safeUrl(value.reference)
    || (value.cvss !== undefined && !isScore(value.cvss)) || value.level !== advisoryLevel(value.cvss?.score)
    || (value.withdrawn !== undefined && value.withdrawn !== true)
    || !Array.isArray(value.affected) || !value.affected.every(item => isRecord(item) && typeof item.purl === 'string'
      && item.purl.startsWith('pkg:') && Array.isArray(item.fixed) && item.fixed.every(version => typeof version === 'string' && version)
      && (item.cvss === undefined || isScore(item.cvss)))) {
    return false;
  }
  return true;
}

export interface AdvisoryLink {
  readonly source: number;
  readonly package: string;
  readonly ids: readonly string[];
}

export type AdvisoryResult = {
  readonly source: typeof osvSource;
  readonly unchecked: number;
  readonly groups?: readonly string[];
  /** Rows skipped because their labels are outside the configured groups. */
  readonly outsideGroups?: number;
} & (
  | { readonly state: 'checked'; readonly checkedAt: string; readonly links: readonly AdvisoryLink[] }
  | { readonly state: 'not-checked'; readonly reason: string }
);

export const dependencyAdvisories: DataContract<AdvisoryResult> = {
  id: 'repometry.dependency-advisories/v1',
  accepts: isAdvisoryResult,
};

export function advisoryGroups(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.length > 0 && new Set(value).size === value.length
    && value.every(group => typeof group === 'string' && group.length > 0);
}

function isAdvisoryResult(value: unknown): value is AdvisoryResult {
  if (!isRecord(value) || value.source !== osvSource || typeof value.unchecked !== 'number'
    || !Number.isSafeInteger(value.unchecked) || value.unchecked < 0) return false;
  if (value.groups !== undefined && !advisoryGroups(value.groups)) return false;
  if (value.outsideGroups !== undefined && (value.groups === undefined || typeof value.outsideGroups !== 'number'
    || !Number.isSafeInteger(value.outsideGroups) || value.outsideGroups < 1 || value.outsideGroups > value.unchecked)) return false;
  if (value.state === 'not-checked') return typeof value.reason === 'string' && value.reason.length > 0;
  return value.state === 'checked' && advisoryDate(value.checkedAt) && Array.isArray(value.links)
    && value.links.every(link => isRecord(link) && typeof link.source === 'number' && Number.isSafeInteger(link.source)
      && link.source >= 0 && typeof link.package === 'string' && link.package.length > 0
      && Array.isArray(link.ids) && link.ids.length > 0 && link.ids.every(advisoryId));
}

export const dependencyAdvisoryRecords: DataContract<readonly AdvisoryRecord[]> = {
  id: 'repometry.dependency-advisory-records/v1',
  accepts: (value): value is readonly AdvisoryRecord[] => Array.isArray(value) && value.every(isAdvisoryRecord)
    && new Set(value.map(record => record.id)).size === value.length,
};

export function reportAdvisories(products: unknown): AdvisoryResult | undefined {
  return advisoryProduct(products, dependencyAdvisories);
}

export function reportAdvisoryRecords(products: unknown): readonly AdvisoryRecord[] | undefined {
  return advisoryProduct(products, dependencyAdvisoryRecords);
}

function advisoryProduct<T>(products: unknown, contract: DataContract<T>): T | undefined {
  if (!isRecord(products)) return undefined;
  const records = products[contract.id];
  const data = Array.isArray(records) && isRecord(records[0]) ? records[0].value : undefined;
  return contract.accepts(data) ? data : undefined;
}

const registryTypes = new Map([['npm', 'npm'], ['cargo', 'cargo'], ['pypi', 'pypi'], ['rubygems', 'gem'], ['pub', 'pub']]);

export function dependencyPackageUrl(source: DependencySource, row: Dependency): string | undefined {
  const type = registryTypes.get(source.lockfile?.ecosystem ?? '');
  return type === undefined ? undefined : packageUrl(type, row.name);
}
