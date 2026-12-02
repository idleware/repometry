import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';

const [licensesPath, exceptionsPath, flag] = process.argv.slice(2);
assert.ok(licensesPath && exceptionsPath, 'Provide the SPDX License List licenses.json and exceptions.json');
const inputs = await Promise.all([licensesPath, exceptionsPath].map(async path => JSON.parse(await readFile(path, 'utf8'))));
const [{ licenseListVersion: version, licenses }, { licenseListVersion: exceptionVersion, exceptions }] = inputs;
assert.equal(version, exceptionVersion);

// Repometry policy classes, based on the license texts in the pinned SPDX release.
// Network copyleft includes obligations triggered by deployment as well as redistribution.
// The SPDX approval flags below come from the source data.
const classes = {
  permissive: [
    '0BSD', 'AAL', 'AFL-1.1', 'AFL-1.2', 'AFL-2.0', 'AFL-2.1', 'AFL-3.0',
    'Apache-1.0', 'Apache-1.1', 'Apache-2.0', 'BSD-1-Clause', 'BSD-2-Clause', 'BSD-2-Clause-FreeBSD',
    'BSD-2-Clause-NetBSD', 'BSD-2-Clause-Patent', 'BSD-3-Clause', 'BSD-3-Clause-Attribution', 'BSD-3-Clause-Clear',
    'BSD-3-Clause-LBNL', 'BSD-4-Clause', 'BSL-1.0', 'CC-BY-1.0', 'CC-BY-2.0', 'CC-BY-2.5', 'CC-BY-3.0',
    'CC-BY-4.0', 'CDLA-Permissive-1.0', 'CDLA-Permissive-2.0', 'CECILL-B', 'CERN-OHL-P-2.0', 'ECL-1.0',
    'ECL-2.0', 'Entessa', 'EUDatagrid', 'Fair', 'HPND', 'ICU', 'IJG', 'Intel', 'ISC', 'LiLiQ-P-1.1',
    'MirOS', 'MIT', 'MIT-0', 'MIT-advertising', 'MIT-CMU', 'MIT-enna', 'MIT-feh',
    'MIT-Modern-Variant', 'MIT-open-group', 'MS-PL', 'MulanPSL-1.0', 'MulanPSL-2.0', 'NCSA', 'NGPL',
    'NTP', 'NTP-0', 'ODC-By-1.0', 'OpenSSL', 'PHP-3.0', 'PHP-3.01', 'PostgreSQL', 'PSF-2.0',
    'Python-2.0', 'SGI-B-2.0', 'TCP-wrappers', 'Unicode-3.0', 'Unicode-DFS-2015', 'Unicode-DFS-2016',
    'UPL-1.0', 'W3C', 'W3C-19980720', 'W3C-20150513', 'X11', 'X11-distribute-modifications-variant',
    'XFree86-1.1', 'Zlib', 'zlib-acknowledgement', 'ZPL-1.1', 'ZPL-2.0', 'ZPL-2.1',
    'ALGLIB-Documentation', 'BlueOak-1.0.0', 'BSD-3-Clause-Open-MPI', 'BSD-ask-to-endorse',
    'CNRI-Python', 'CNRI-Python-GPL-Compatible', 'Condor-1.1', 'curl', 'EFL-1.0', 'EFL-2.0',
    'FSFAP', 'FTL', 'iMatix', 'Imlib2', 'Jam', 'Multics', 'Naumen', 'Nunit', 'OLDAP-2.3',
    'OLDAP-2.7', 'OLDAP-2.8', 'OLFL-1.3', 'OSC-1.0', 'Python-2.0.1', 'SMLNJ', 'StandardML-NJ',
    'VSL-1.0', 'WordNet', 'xinetd', 'Xnet', 'Zend-2.0',
  ],
  'public-domain': ['CC0-1.0', 'Unlicense', 'WTFPL', 'ANTLR-PD', 'PDDL-1.0'],
  'weak-copyleft': [
    'Artistic-1.0', 'Artistic-1.0-cl8', 'Artistic-1.0-Perl', 'Artistic-2.0',
    'CDDL-1.0', 'CDDL-1.1', 'CECILL-C', 'CERN-OHL-W-2.0', 'CPL-1.0', 'EPL-1.0', 'EPL-2.0', 'IPL-1.0',
    'MPL-1.0', 'MPL-1.1', 'MPL-2.0', 'MPL-2.0-no-copyleft-exception', 'MS-RL', 'OFL-1.0', 'OFL-1.0-no-RFN',
    'OFL-1.0-RFN', 'OFL-1.1', 'OFL-1.1-no-RFN', 'OFL-1.1-RFN', 'QPL-1.0', 'LiLiQ-R-1.1',
    'APL-1.0', 'BitTorrent-1.1', 'CATOSL-1.1', 'ClArtistic', 'CUA-OPL-1.0', 'eCos-2.0', 'gnuplot',
    'IPA', 'LPL-1.0', 'LPL-1.02', 'LPPL-1.2', 'LPPL-1.3a', 'LPPL-1.3c', 'Motosoto', 'NASA-1.3',
    'Nokia', 'NOSL', 'NPL-1.0', 'NPL-1.1', 'OGTSL', 'OSET-PL-2.1', 'RSCPL', 'Ruby', 'SISSL',
    'SPL-1.0', 'Vim', 'wxWindows', 'YPL-1.1', 'Zimbra-1.3',
  ],
  'strong-copyleft': [
    'CC-BY-SA-1.0', 'CC-BY-SA-2.0', 'CC-BY-SA-2.5', 'CC-BY-SA-3.0', 'CC-BY-SA-4.0', 'CECILL-1.0', 'CECILL-1.1',
    'CECILL-2.0', 'CECILL-2.1', 'CERN-OHL-S-2.0', 'EUPL-1.0', 'EUPL-1.1', 'EUPL-1.2', 'LiLiQ-Rplus-1.1',
    'ODbL-1.0', 'RPL-1.1', 'RPL-1.5', 'SimPL-2.0', 'Sleepycat',
    'Frameworx-1.0', 'OCLC-2.0',
  ],
  'network-copyleft': [
    'OSL-1.0', 'OSL-1.1', 'OSL-2.0', 'OSL-2.1', 'OSL-3.0',
    'APSL-1.0', 'APSL-1.1', 'APSL-1.2', 'APSL-2.0', 'CAL-1.0', 'CAL-1.0-Combined-Work-Exception',
    'CPAL-1.0', 'NPOSL-3.0', 'RPSL-1.0', 'UCL-1.0', 'Watcom-1.0',
  ],
  'source-available': ['Aladdin', 'BUSL-1.1', 'Elastic-2.0', 'SSPL-1.0', 'PolyForm-Noncommercial-1.0.0', 'PolyForm-Small-Business-1.0.0'],
};
const byId = new Map(licenses.map(license => [license.licenseId, license]));
const assigned = new Map();
for (const [kind, ids] of Object.entries(classes)) {
  for (const id of ids) {
    assert.ok(byId.has(id), 'Unknown classified SPDX identifier: ' + id);
    assert.ok(!assigned.has(id), 'Repeated SPDX classification: ' + id);
    assigned.set(id, kind);
  }
}
function gnuClass(id) {
  if (/^AGPL-[0-9]/.test(id)) return 'network-copyleft';
  if (/^LGPL-[0-9]/.test(id)) return 'weak-copyleft';
  if (/^(?:GPL|GFDL)-[0-9]/.test(id)) return 'strong-copyleft';
}
for (const { licenseId, isOsiApproved, isFsfLibre } of licenses) {
  if (isOsiApproved || isFsfLibre) {
    assert.ok(assigned.has(licenseId) || gnuClass(licenseId), 'Missing class for open SPDX license: ' + licenseId);
  }
}
const catalog = licenses.map(({ licenseId, isOsiApproved, isFsfLibre }) => [licenseId, [
  isOsiApproved === true, isFsfLibre === true, assigned.get(licenseId) ?? gnuClass(licenseId),
].filter(entry => entry !== undefined)]);
// Full license names, compared ignoring case, whitespace and a trailing period. A deprecated identifier keeps its
// name only when no current identifier shares it, so GNU names resolve to the -only and -or-later forms.
const nameKey = name => name.trim().replace(/\s+/g, ' ').replace(/\.$/, '').toLowerCase();
const named = new Map();
for (const { licenseId, name, isDeprecatedLicenseId } of [...licenses].sort((a, b) => a.isDeprecatedLicenseId - b.isDeprecatedLicenseId)) {
  const key = nameKey(name);
  const current = named.get(key);
  if (current === undefined) named.set(key, { id: licenseId, name, deprecated: isDeprecatedLicenseId });
  else assert.ok(isDeprecatedLicenseId && !current.deprecated, 'Ambiguous SPDX license name: ' + name);
}
const names = [...named.values()].map(({ name, id }) => [name.trim().replace(/\s+/g, ' '), id])
  .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
const content = '{\n  "version": ' + JSON.stringify(version) + ',\n  "licenses": {\n'
  + catalog.map(([id, fields]) => '    ' + JSON.stringify(id) + ': ' + JSON.stringify(fields)).join(',\n')
  + '\n  },\n  "names": {\n'
  + names.map(([name, id]) => '    ' + JSON.stringify(name) + ': ' + JSON.stringify(id)).join(',\n')
  + '\n  },\n  "exceptions": ' + JSON.stringify(exceptions.map(entry => entry.licenseExceptionId)) + '\n}\n';
const output = new URL('../packages/core/src/main/resources/licenses/spdx.json', import.meta.url);
if (flag === '--check') assert.equal(await readFile(output, 'utf8'), content, 'Generated SPDX catalogue is stale');
else await writeFile(output, content, 'utf8');
