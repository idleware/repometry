import assert from 'node:assert/strict';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { licenseFingerprint } from '@repometry/inspections/internal/legal/license-fingerprint.js';

// Rebuilds the project license fingerprints from an extracted SPDX license-list-data release, offline.
// Build @repometry/inspections first: the fingerprint is the runtime implementation, so both sides normalize alike.
const [directory, flag] = process.argv.slice(2);
assert.ok(directory, 'Provide the extracted SPDX license-list-data directory');
const read = async path => JSON.parse(await readFile(join(directory, path), 'utf8'));
const [{ licenseListVersion: version, licenses }, { licenseListVersion: exceptionVersion }] =
  await Promise.all([read('json/licenses.json'), read('json/exceptions.json')]);
assert.equal(version, exceptionVersion);

// Common distributions of these texts that leave out the appendix after the terms.
const withoutAppendix = { 'Apache-2.0': 'END OF TERMS AND CONDITIONS' };

const byFingerprint = new Map();
const add = (text, id) => {
  const fingerprint = licenseFingerprint(text);
  byFingerprint.set(fingerprint, [...byFingerprint.get(fingerprint) ?? [], id]);
};
for (const { licenseId, isDeprecatedLicenseId } of licenses) {
  const text = await readFile(join(directory, 'text', (isDeprecatedLicenseId ? 'deprecated_' : '') + licenseId + '.txt'), 'utf8');
  add(text, licenseId);
  const end = withoutAppendix[licenseId];
  if (end !== undefined) {
    assert.ok(text.includes(end), 'Missing the end of terms in ' + licenseId);
    add(text.slice(0, text.indexOf(end) + end.length), licenseId);
  }
}

// A deprecated identifier stays only when no current identifier shares its text, so GPL-2.0 resolves to the
// -only and -or-later forms while GPL-2.0+ and wxWindows keep their own texts.
const deprecated = new Set(licenses.filter(license => license.isDeprecatedLicenseId).map(license => license.licenseId));
const entries = [...byFingerprint].map(([fingerprint, ids]) => {
  const current = ids.filter(id => !deprecated.has(id));
  return [fingerprint, [...new Set(current.length > 0 ? current : ids)].sort((a, b) => a < b ? -1 : a > b ? 1 : 0)];
}).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
const content = '{\n  "version": ' + JSON.stringify(version) + ',\n  "fingerprints": {\n'
  + entries.map(([fingerprint, ids]) => '    ' + JSON.stringify(fingerprint) + ': ' + JSON.stringify(ids)).join(',\n')
  + '\n  }\n}\n';
const output = new URL('../packages/inspections/src/main/resources/licenses/project-fingerprints.json', import.meta.url);
if (flag === '--check') assert.equal(await readFile(output, 'utf8'), content, 'Generated license fingerprints are stale');
else await writeFile(output, content, 'utf8');
