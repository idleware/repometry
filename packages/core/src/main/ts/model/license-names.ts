import spdx from '../../resources/licenses/spdx.json' with { type: 'json' };
import { evaluateLicenseExpression } from './license-expression.js';
import { catalog } from './spdx-catalog.js';

/**
 * Exact license names with one published meaning, as SPDX. A name matches ignoring case, whitespace and a trailing
 * period, and nothing else: no partial or fuzzy match. A name that does not pin one license and version has no entry.
 *
 * `name` covers SPDX full names, PyPI trove classifiers, Maven POM license names and canonical license URLs.
 * `cpan` covers the license strings of CPAN::Meta::Spec, which only CPAN metadata uses.
 */
export type LicenseVocabulary = 'name' | 'cpan';

// trove-classifiers 2026.9.21.13: the License classifiers that name a version or an SPDX identifier, or whose title
// is the SPDX or OSI name of exactly one license. "v3" names that version alone: "v3 or later" is its own classifier.
// Version-less titles such as "Apache Software License" or "BSD License" stay unmapped.
const classifiers: Readonly<Record<string, string>> = {
  'License :: Aladdin Free Public License (AFPL)': 'Aladdin',
  'License :: CC0 1.0 Universal (CC0 1.0) Public Domain Dedication': 'CC0-1.0',
  'License :: CeCILL-B Free Software License Agreement (CECILL-B)': 'CECILL-B',
  'License :: CeCILL-C Free Software License Agreement (CECILL-C)': 'CECILL-C',
  'License :: Nokia Open Source License (NOKOS)': 'Nokia',
  'License :: OSI Approved :: Attribution Assurance License': 'AAL',
  'License :: OSI Approved :: Blue Oak Model License (BlueOak-1.0.0)': 'BlueOak-1.0.0',
  'License :: OSI Approved :: Boost Software License 1.0 (BSL-1.0)': 'BSL-1.0',
  'License :: OSI Approved :: CEA CNRS Inria Logiciel Libre License, version 2.1 (CeCILL-2.1)': 'CECILL-2.1',
  'License :: OSI Approved :: CMU License (MIT-CMU)': 'MIT-CMU',
  'License :: OSI Approved :: Common Development and Distribution License 1.0 (CDDL-1.0)': 'CDDL-1.0',
  'License :: OSI Approved :: Eclipse Public License 1.0 (EPL-1.0)': 'EPL-1.0',
  'License :: OSI Approved :: Eclipse Public License 2.0 (EPL-2.0)': 'EPL-2.0',
  'License :: OSI Approved :: Educational Community License, Version 2.0 (ECL-2.0)': 'ECL-2.0',
  'License :: OSI Approved :: European Union Public Licence 1.0 (EUPL 1.0)': 'EUPL-1.0',
  'License :: OSI Approved :: European Union Public Licence 1.1 (EUPL 1.1)': 'EUPL-1.1',
  'License :: OSI Approved :: European Union Public Licence 1.2 (EUPL 1.2)': 'EUPL-1.2',
  'License :: OSI Approved :: GNU Affero General Public License v3': 'AGPL-3.0-only',
  'License :: OSI Approved :: GNU Affero General Public License v3 or later (AGPLv3+)': 'AGPL-3.0-or-later',
  'License :: OSI Approved :: GNU General Public License v2 (GPLv2)': 'GPL-2.0-only',
  'License :: OSI Approved :: GNU General Public License v2 or later (GPLv2+)': 'GPL-2.0-or-later',
  'License :: OSI Approved :: GNU General Public License v3 (GPLv3)': 'GPL-3.0-only',
  'License :: OSI Approved :: GNU General Public License v3 or later (GPLv3+)': 'GPL-3.0-or-later',
  'License :: OSI Approved :: GNU Lesser General Public License v3 (LGPLv3)': 'LGPL-3.0-only',
  'License :: OSI Approved :: GNU Lesser General Public License v3 or later (LGPLv3+)': 'LGPL-3.0-or-later',
  'License :: OSI Approved :: Historical Permission Notice and Disclaimer (HPND)': 'HPND',
  'License :: OSI Approved :: ISC License (ISCL)': 'ISC',
  'License :: OSI Approved :: Intel Open Source License': 'Intel',
  'License :: OSI Approved :: MIT License': 'MIT',
  'License :: OSI Approved :: MIT No Attribution License (MIT-0)': 'MIT-0',
  'License :: OSI Approved :: MirOS License (MirOS)': 'MirOS',
  'License :: OSI Approved :: Motosoto License': 'Motosoto',
  'License :: OSI Approved :: Mozilla Public License 1.0 (MPL)': 'MPL-1.0',
  'License :: OSI Approved :: Mozilla Public License 1.1 (MPL 1.1)': 'MPL-1.1',
  'License :: OSI Approved :: Mozilla Public License 2.0 (MPL 2.0)': 'MPL-2.0',
  'License :: OSI Approved :: Mulan Permissive Software License v2 (MulanPSL-2.0)': 'MulanPSL-2.0',
  'License :: OSI Approved :: NASA Open Source Agreement v1.3 (NASA-1.3)': 'NASA-1.3',
  'License :: OSI Approved :: Nethack General Public License': 'NGPL',
  'License :: OSI Approved :: Nokia Open Source License': 'Nokia',
  'License :: OSI Approved :: Open Group Test Suite License': 'OGTSL',
  'License :: OSI Approved :: Open Software License 3.0 (OSL-3.0)': 'OSL-3.0',
  'License :: OSI Approved :: PostgreSQL License': 'PostgreSQL',
  'License :: OSI Approved :: Python License (CNRI Python License)': 'CNRI-Python',
  'License :: OSI Approved :: Ricoh Source Code Public License': 'RSCPL',
  'License :: OSI Approved :: SIL Open Font License 1.1 (OFL-1.1)': 'OFL-1.1',
  'License :: OSI Approved :: Sleepycat License': 'Sleepycat',
  'License :: OSI Approved :: The Unlicense (Unlicense)': 'Unlicense',
  'License :: OSI Approved :: University of Illinois/NCSA Open Source License': 'NCSA',
  'License :: OSI Approved :: Vovida Software License 1.0': 'VSL-1.0',
  'License :: OSI Approved :: X.Net License': 'Xnet',
  'License :: OSI Approved :: Zero-Clause BSD (0BSD)': '0BSD',
  'License :: OSI Approved :: zlib/libpng License': 'Zlib',
};

// CPAN::Meta::Spec version 2 license strings. perl_5 is "Artistic 1 & GPL 1 or later"; every other GNU string names
// one version. mit, openssl and zlib are SPDX identifiers already. sun names no SISSL version, and open_source,
// restricted, unrestricted and unknown name no license.
const cpan: Readonly<Record<string, string>> = {
  agpl_3: 'AGPL-3.0-only', apache_1_1: 'Apache-1.1', apache_2_0: 'Apache-2.0', artistic_1: 'Artistic-1.0',
  artistic_2: 'Artistic-2.0', bsd: 'BSD-3-Clause', freebsd: 'BSD-2-Clause-FreeBSD', gfdl_1_2: 'GFDL-1.2-only',
  gfdl_1_3: 'GFDL-1.3-only', gpl_1: 'GPL-1.0-only', gpl_2: 'GPL-2.0-only', gpl_3: 'GPL-3.0-only',
  lgpl_2_1: 'LGPL-2.1-only', lgpl_3_0: 'LGPL-3.0-only', mozilla_1_0: 'MPL-1.0', mozilla_1_1: 'MPL-1.1',
  perl_5: 'Artistic-1.0-Perl OR GPL-1.0-or-later', qpl_1_0: 'QPL-1.0', ssleay: 'SSLeay-standalone',
};

// Maven POM license names in wide use that are not SPDX names, each naming one license and version.
const pomNames: Readonly<Record<string, string>> = {
  'Apache License, Version 2.0': 'Apache-2.0',
  'Apache Software License - Version 2.0': 'Apache-2.0',
  'Eclipse Public License - v 1.0': 'EPL-1.0',
  'Eclipse Public License - v 2.0': 'EPL-2.0',
  'Mozilla Public License, Version 2.0': 'MPL-2.0',
  'The Apache License, Version 2.0': 'Apache-2.0',
  'The Apache Software License, Version 2.0': 'Apache-2.0',
  'The MIT License': 'MIT',
  'Universal Permissive License, Version 1.0': 'UPL-1.0',
};

// Canonical license URLs, without the scheme, `www.` and a trailing slash. spdx.org and opensource.org URLs that end in
// an SPDX identifier resolve through the catalogue.
const urls: Readonly<Record<string, string>> = {
  'apache.org/licenses/license-2.0': 'Apache-2.0',
  'apache.org/licenses/license-2.0.html': 'Apache-2.0',
  'apache.org/licenses/license-2.0.txt': 'Apache-2.0',
  'creativecommons.org/publicdomain/zero/1.0': 'CC0-1.0',
  'eclipse.org/legal/epl-2.0': 'EPL-2.0',
  'eclipse.org/legal/epl-v10.html': 'EPL-1.0',
  'eclipse.org/legal/epl-v20.html': 'EPL-2.0',
  'mozilla.org/mpl/2.0': 'MPL-2.0',
  'opensource.org/licenses/mit-license.php': 'MIT',
  'oss.oracle.com/licenses/upl': 'UPL-1.0',
};

const nameKey = (text: string) => text.trim().replace(/\s+/g, ' ').replace(/\.$/, '').toLowerCase();

function table(...sources: readonly (readonly (readonly [string, string])[])[]): ReadonlyMap<string, string> {
  const entries = new Map<string, string>();
  for (const [name, id] of sources.flat()) {
    const key = nameKey(name);
    const known = entries.get(key);
    if (known !== undefined && known !== id) throw new Error(`License name "${name}" maps to both ${known} and ${id}`);
    if (!isSpdxExpression(id)) throw new Error(`License name "${name}" maps to ${id}, which is not an SPDX expression`);
    entries.set(key, id);
  }
  return entries;
}

const names = table(Object.entries(spdx.names), Object.entries(classifiers), Object.entries(pomNames));
const cpanNames = table(Object.entries(cpan));
const urlNames = table(Object.entries(urls));

/** The SPDX expression a known license name, URL or CPAN string stands for; undefined for anything else. */
export function spdxFromKnownName(text: string, vocabulary: LicenseVocabulary = 'name'): string | undefined {
  if (vocabulary === 'cpan') return cpanNames.get(nameKey(text));
  const url = /^https?:\/\/(?:www\.)?([^?#:\s]+?)\/?$/i.exec(text.trim())?.[1]?.toLowerCase();
  if (url === undefined) return names.get(nameKey(text));
  const id = /^spdx\.org\/licenses\/([^/]+?)(?:\.html)?$/.exec(url)?.[1] ?? /^opensource\.org\/licenses?\/([^/]+)$/.exec(url)?.[1];
  return catalog.get(id ?? '')?.id ?? urlNames.get(url);
}

/**
 * Declared licenses as SPDX: each one stays when it is an SPDX expression, or else becomes the expression its known name
 * stands for. Undefined when any one is neither, so a list is mapped whole or not at all.
 */
export function spdxLicenses(values: readonly string[], vocabulary: LicenseVocabulary = 'name'): string[] | undefined {
  const result: string[] = [];
  for (const value of values) {
    const id = isSpdxExpression(value) ? value : spdxFromKnownName(value, vocabulary);
    if (id === undefined) return undefined;
    result.push(id);
  }
  return result;
}

/** A POM license from its name and URL. Undefined when neither names one license, or when the two disagree. */
export function spdxFromPomLicense(name: string, url: string): string | undefined {
  const byName = catalog.get(nameKey(name))?.id ?? spdxFromKnownName(name);
  const byUrl = url.trim() ? spdxFromKnownName(url) : undefined;
  if (byName !== undefined && byUrl !== undefined && byName !== byUrl) return undefined;
  return byName ?? byUrl;
}

function isSpdxExpression(value: string): boolean {
  return evaluateLicenseExpression(value, () => 'allowed') === 'allowed';
}
