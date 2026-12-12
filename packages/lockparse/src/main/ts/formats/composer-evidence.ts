import { isRecord } from '../json.js';
import type { LockPackage, PackageSource } from '../model.js';

function sourceOf(entry: Record<string, unknown>): PackageSource {
  const source = entry.source;
  const dist = entry.dist;
  if (isRecord(dist) && dist.type === 'path') return 'path';
  if (isRecord(dist) && typeof dist.url === 'string' && dist.url.trim()) return distributionSource(dist.url, entry['notification-url']);
  return isRecord(source) && source.type === 'git' ? 'git' : 'unknown';
}

function distributionSource(url: string, notify: unknown): PackageSource {
  if (/^file:/i.test(url)) return 'path';
  // The notification URL is attached by Composer repositories, including Packagist.
  const repository = typeof notify === 'string' && /^https?:\/\//i.test(notify)
    || /^https?:\/\/(?:[^/?#:]+\.)?packagist\.org(?=[:/?#]|$)/i.test(url);
  return repository && /^https?:\/\//i.test(url) ? 'registry' : 'url';
}

function licenseOf(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const text = value.trim();
    return /^\(([A-Za-z0-9.+-]+)\)$/.exec(text)?.[1] ?? (text || undefined);
  }
  if (isRecord(value) && typeof value.type === 'string') return licenseOf(value.type);
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const choices = value.map(item => typeof item === 'string' || isRecord(item) ? licenseOf(item) : undefined);
  return choices.every(choice => choice !== undefined) ? choices.join(' OR ') : undefined;
}

/** Composer evidence shared with the legacy reader for noncanonical package coordinates. */
export function composerEvidence(entry: Record<string, unknown>): Pick<LockPackage, 'license' | 'source' | 'integrity'> {
  const license = licenseOf(entry.license);
  const integrity = isRecord(entry.dist) && typeof entry.dist.shasum === 'string' && /^[a-f0-9]{40}$/i.test(entry.dist.shasum)
    ? 'sha1:' + entry.dist.shasum : undefined;
  return { source: sourceOf(entry), ...(license === undefined ? {} : { license }), ...(integrity === undefined ? {} : { integrity }) };
}
