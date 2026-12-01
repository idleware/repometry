// Advisory IDs as links wherever the viewer shows one: a CVE opens its record, a GitHub advisory its page, any other OSV ID
// its osv.dev page.
import { externalLink } from './viewer-dom.js';

const cve = /^CVE-\d{4}-\d+$/;
const ghsa = /^GHSA(?:-[0-9a-z]{4}){3}$/;
/** The IDs a message may name: CVEs, GitHub advisories and the OSV databases' own IDs, such as PYSEC-2024-12 or GO-2024-2611. */
const mentioned = /\b(?:CVE-\d{4}-\d+|GHSA(?:-[0-9a-z]{4}){3}|(?:PYSEC|GO|RUSTSEC|MAL|OSV|GSD|RSEC|BIT|CURL|UVI)-\d{4}-\d+)\b/g;

/** Where an advisory ID leads: its CVE record, its GitHub advisory, or its OSV page. */
export function advisoryHref(id: string): string {
  if (cve.test(id)) return `https://www.cve.org/CVERecord?id=${encodeURIComponent(id)}`;
  if (ghsa.test(id)) return `https://github.com/advisories/${encodeURIComponent(id)}`;
  return `https://osv.dev/vulnerability/${encodeURIComponent(id)}`;
}

/** An advisory ID as a link that opens in a new tab, as the viewer's other external links do. */
export function advisoryLink(id: string, className?: string): HTMLAnchorElement {
  return externalLink(advisoryHref(id), id, className);
}

/** Plain text with each advisory ID it names as a link; the text is never read as markup. */
export function withAdvisoryLinks(text: string): (string | HTMLAnchorElement)[] {
  const parts: (string | HTMLAnchorElement)[] = [];
  let last = 0;
  for (const match of text.matchAll(mentioned)) {
    if (match.index > last) parts.push(text.slice(last, match.index));
    parts.push(advisoryLink(match[0]));
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}
