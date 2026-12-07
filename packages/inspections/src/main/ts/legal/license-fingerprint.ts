import { createHash } from 'node:crypto';
import catalog from '../../resources/licenses/project-fingerprints.json' with { type: 'json' };

const fingerprints: Readonly<Record<string, readonly string[]>> = catalog.fingerprints;

export function identifyLicenseText(text: string): readonly string[] {
  return fingerprints[licenseFingerprint(text)] ?? [];
}

const title = /^(?:#{1,6}\s+)?(?:the\s+)?(?:mit|isc|(?:zero[- ]clause bsd|bsd [023][- ]clause)) license(?:\s+\((?:mit|isc|bsd-[023]-clause)\))?(?:\s+#+)?$/i;
const apacheAppendix = /^appendix: how to apply the apache license to your work\.$/i;
const apacheOwner = /^copyright\s+(?:(?:\(c\)|©)\s*)?\d{4}\b.{1,240}$/i;
const apacheExample = /^licensed under the apache license, version 2\.0\b/i;
const copyright = /^(?:copyright\b|©|\(c\))(?:\s|[:(]|$)/i;
const listMarker = /^(?:\d{1,2}[.)]|\([a-z\d]{1,2}\)|[*•-])\s+/;
const bsdPreamble = 'redistribution and use in source and binary forms';

/** SHA-256 of the license text with its variable fields (title, copyright, list markers, BSD holders) normalized. */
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
  const normalized = body.map(line => line.replace(listMarker, '')).join(' ').normalize('NFC').toLowerCase()
    .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/https?:\/\//g, 'http://')
    .replace(/\s+/g, ' ').trim();
  return createHash('sha256').update(normalized.includes(bsdPreamble) ? normalizeBsdHolders(normalized) : normalized).digest('hex');
}

/** Replace the holder named in the standard BSD endorsement clause and disclaimer with fixed tokens. */
function normalizeBsdHolders(text: string): string {
  return text
    .replace(/(?:``|''|"|')as is(?:''|"|')/g, '"as is"')
    .replace(/\bneither the name of (?:[^"]{1,200}?) nor the names of (its|any|their) contributors\b/g,
      'neither the name of <holder> nor the names of $1 contributors')
    .replace(/\bis provided by [^"]{1,200}? "as is"/g, 'is provided by <holder> "as is"')
    .replace(/\bin no event shall [^"]{1,200}? be liable\b/g, 'in no event shall <holder> be liable');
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
