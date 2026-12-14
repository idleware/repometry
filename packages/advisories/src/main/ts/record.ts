import cvss from '@brightsec/cvss';
import { advisoryDate, advisoryId, advisoryLevel, safeUrl, osvPackageUrl } from '@repometry/core/internal/dependencies.js';
import type { AdvisoryRecord, AffectedPackage, Score } from '@repometry/core/internal/dependencies.js';
import { isRecord } from '@repometry/core/internal/inputs.js';

function cvssScore(vector: string, type: unknown): number | undefined {
  try {
    if (type === 'CVSS_V2') return cvss.calculateBaseScore(vector.startsWith('CVSS:') ? vector : 'CVSS:2.0/' + vector);
    if ((type === 'CVSS_V3' && /^CVSS:3\.[01]\//.test(vector))
      || (type === 'CVSS_V4' && vector.startsWith('CVSS:4.0/'))) return cvss.calculateBaseScore(vector);
  } catch {
    // Advisory sources may provide a missing, unrecognised, or invalid score.
  }
  return undefined;
}

function severity(value: unknown): Score | undefined {
  if (!Array.isArray(value)) return undefined;
  let highest: Score | undefined;
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.score !== 'string' || entry.score.length > 512) continue;
    const vector = entry.score.trim();
    const score = cvssScore(vector, entry.type);
    if (!validScore(score)) continue;
    if (highest === undefined || score > highest.score) highest = { vector, score };
  }
  return highest;
}

function validScore(score: number | undefined): score is number {
  return score !== undefined && Number.isFinite(score) && score >= 0 && score <= 10;
}

function higherScore(previous: Score | undefined, candidate: Score | undefined): Score | undefined {
  if (candidate === undefined || (previous !== undefined && candidate.score <= previous.score)) return previous;
  return candidate;
}

function fixedVersions(ranges: unknown): readonly string[] {
  if (!Array.isArray(ranges)) return [];
  return ranges.flatMap(range => {
    if (!isRecord(range) || !Array.isArray(range.events) || range.type === 'GIT') return [];
    return range.events.flatMap(event => isRecord(event) && typeof event.fixed === 'string' && event.fixed.trim()
      ? [event.fixed.trim()] : []);
  });
}

function affectedPackages(affected: unknown): AffectedPackage[] {
  const packages = new Map<string, AffectedPackage>();
  if (!Array.isArray(affected)) return [];
  for (const row of affected) {
    if (!isRecord(row) || !isRecord(row.package)) continue;
    const { ecosystem, name } = row.package;
    if (typeof ecosystem !== 'string' || typeof name !== 'string') continue;
    const purl = osvPackageUrl(ecosystem, name);
    if (purl === undefined) continue;
    const previous = packages.get(purl);
    const cvss = higherScore(previous?.cvss, severity(row.severity));
    const fixed = [...new Set([...previous?.fixed ?? [], ...fixedVersions(row.ranges)])];
    packages.set(purl, { purl, fixed, ...(cvss === undefined ? {} : { cvss }) });
  }
  return [...packages.values()];
}

function advisoryReference(value: unknown): string | undefined {
  if (!Array.isArray(value)) return undefined;
  for (const reference of value) {
    if (!isRecord(reference) || reference.type !== 'ADVISORY') continue;
    const url = safeUrl(reference.url);
    if (url) return url;
  }
  return undefined;
}

export function trimAdvisory(id: string, value: unknown): AdvisoryRecord {
  if (!advisoryId(id) || !isRecord(value) || value.id !== id || !advisoryDate(value.modified)) {
    throw new Error('OSV returned an invalid advisory record');
  }
  const aliases = Array.isArray(value.aliases) ? [...new Set(value.aliases.filter(advisoryId))].sort() : [];
  const summary = typeof value.summary === 'string' ? value.summary.trim().replace(/\s+/g, ' ').slice(0, 1024) : '';
  const affected = affectedPackages(value.affected);
  const cvss = severity(value.severity) ?? affected.reduce<Score | undefined>((highest, item) => higherScore(highest, item.cvss), undefined);
  return {
    id, aliases, ...(advisoryDate(value.published) ? { published: value.published } : {}), modified: value.modified,
    summary: summary || 'Known vulnerability', reference: advisoryReference(value.references) ?? `https://osv.dev/vulnerability/${id}`,
    level: advisoryLevel(cvss?.score), ...(cvss === undefined ? {} : { cvss }), affected,
    ...(advisoryDate(value.withdrawn) ? { withdrawn: true as const } : {}),
  };
}
