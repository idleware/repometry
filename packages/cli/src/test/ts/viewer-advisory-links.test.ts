import { resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { advisoryHref, withAdvisoryLinks } from '@repometry/report/internal/html/app/viewer-advisory-links.js';

beforeEach(() => resetDom());

test('an advisory ID leads to its CVE record, its GitHub advisory, or its OSV page', () => {
  assert.equal(advisoryHref('CVE-2026-13149'), 'https://www.cve.org/CVERecord?id=CVE-2026-13149');
  assert.equal(advisoryHref('GHSA-v6h2-p8h4-qcjw'), 'https://github.com/advisories/GHSA-v6h2-p8h4-qcjw');
  assert.equal(advisoryHref('PYSEC-2024-12'), 'https://osv.dev/vulnerability/PYSEC-2024-12');
  assert.equal(advisoryHref('RUSTSEC-2021-0001'), 'https://osv.dev/vulnerability/RUSTSEC-2021-0001');
});

test('text keeps every character and links only the IDs it names', () => {
  const parts = withAdvisoryLinks('GO-2024-2611 and CVE-2024-1 apply; GOAL-2024-1, xCVE-2024-1 and ghsa do not.');
  const links = parts.filter((part): part is HTMLAnchorElement => typeof part !== 'string');
  assert.deepEqual(links.map(anchor => anchor.textContent), ['GO-2024-2611', 'CVE-2024-1']);
  assert.equal(parts.map(part => typeof part === 'string' ? part : part.textContent).join(''),
    'GO-2024-2611 and CVE-2024-1 apply; GOAL-2024-1, xCVE-2024-1 and ghsa do not.');
  assert.deepEqual(withAdvisoryLinks('No advisory here.'), ['No advisory here.']);
  assert.deepEqual(withAdvisoryLinks(''), []);
});
