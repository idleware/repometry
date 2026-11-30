import { createHash } from 'node:crypto';
import catalog from '../../../resources/licenses/project-fingerprints.json' with { type: 'json' };

const fingerprints: Readonly<Record<string, readonly string[]>> = catalog.fingerprints;

export function identifyLicenseText(text: string): readonly string[] {
  return fingerprints[licenseFingerprint(text)] ?? [];
}

const title = /^(?:#{1,6}\s+)?(?:the\s+)?(?:mit|isc|(?:zero[- ]clause bsd|bsd [023][- ]clause)) license(?:\s+\((?:mit|isc|bsd-[023]-clause)\))?(?:\s+#+)?$/i;
const apacheAppendix = /^appendix: how to apply the apache license to your work\.$/i;
const apacheOwner = /^copyright\s+(?:(?:\(c\)|©)\s*)?\d{4}\b.{1,240}$/i;
const apacheExample = /^licensed under the apache license, version 2\.0\b/i;
const copyright = /^(?:copyright\b|©|\(c\))(?:\s|[:(]|$)/i;

export function licenseFingerprint(text: string): string {
  const lines = text.trim().split(/\r?\n/).map(line => line.trim());
  let first = title.test(lines[0]!) ? 1 : 0;
  while (first < lines.length && (lines[first] === '' || copyright.test(lines[first]!) || /^all rights reserved\.?$/i.test(lines[first]!))) {
    first++;
  }
  const body = lines.slice(first);
  if (/^apache license$/i.test(body[0] ?? '') && /^version 2\.0\b/i.test(body[1] ?? '')) {
    normalizeApacheOwner(body);
  }
  const normalized = body.join(' ').normalize('NFC').toLowerCase()
    .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/https?:\/\//g, 'http://')
    .replace(/\s+/g, ' ').trim();
  return createHash('sha256').update(normalized).digest('hex');
}

/** Normalize only the example copyright line in the standard Apache application appendix. */
function normalizeApacheOwner(lines: string[]): void {
  const end = lines.findIndex(line => /^end of terms and conditions$/i.test(line));
  if (end < 0) return;
  const appendix = lines.findIndex((line, index) => index > end && apacheAppendix.test(line));
  if (appendix < 0) return;
  const example = lines.findIndex((line, index) => index > appendix && apacheExample.test(line));
  if (example < 0) return;
  let owner = example - 1;
  while (owner > appendix && lines[owner] === '') owner--;
  if (apacheOwner.test(lines[owner] ?? '')) lines[owner] = 'Copyright [yyyy] [name of copyright owner]';
  for (let i = appendix + 1; i < owner; i++) {
    lines[i] = lines[i]!.replace(/enclosed by brackets "{}"/i, 'enclosed by brackets "[]"');
  }
}
