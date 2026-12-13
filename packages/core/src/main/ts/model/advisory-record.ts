import { isRecord } from './plugin-data.js';
import type { AdvisoryLevel, AdvisoryRecord, Score } from './dependency-advisory.js';

const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,127}$/;

export function advisoryId(value: unknown): value is string {
  return typeof value === 'string' && idPattern.test(value);
}

export function advisoryDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value));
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
  if (!isRecord(value) || typeof value.vector !== 'string' || !value.vector.length || typeof value.score !== 'number') return false;
  return Number.isFinite(value.score) && value.score >= 0 && value.score <= 10;
}

export function readAdvisoryRecord(id: string, bytes: string): AdvisoryRecord {
  const value: unknown = JSON.parse(bytes);
  if (!isAdvisoryRecord(value) || value.id !== id) throw new Error('Invalid stored advisory record');
  return value;
}

export function isAdvisoryRecord(value: unknown): value is AdvisoryRecord {
  if (!isRecord(value) || !advisoryId(value.id) || !advisoryDate(value.modified)) return false;
  if (value.published !== undefined && !advisoryDate(value.published)) return false;
  if (typeof value.summary !== 'string' || !value.summary || !Array.isArray(value.aliases) || !value.aliases.every(advisoryId)) return false;
  if (!safeUrl(value.reference) || (value.cvss !== undefined && !isScore(value.cvss))) return false;
  if (value.level !== advisoryLevel(value.cvss?.score) || (value.withdrawn !== undefined && value.withdrawn !== true)) return false;
  return Array.isArray(value.affected) && value.affected.every(isAffectedPackage);
}

function isAffectedPackage(item: unknown): boolean {
  if (!isRecord(item) || typeof item.purl !== 'string' || !item.purl.startsWith('pkg:') || !Array.isArray(item.fixed)) return false;
  return item.fixed.every(version => typeof version === 'string' && version) && (item.cvss === undefined || isScore(item.cvss));
}
