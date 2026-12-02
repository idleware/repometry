import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluateLicenseExpression } from '../../main/ts/model/license-expression.js';
import { spdxFromKnownName, spdxFromPomLicense, spdxLicenses } from '../../main/ts/model/license-names.js';
import spdx from '../../main/resources/licenses/spdx.json' with { type: 'json' };

test('exact license names from each source map to SPDX', () => {
  assert.equal(spdxFromKnownName('License :: OSI Approved :: MIT License'), 'MIT');
  assert.equal(spdxFromKnownName('License :: OSI Approved :: GNU General Public License v3 (GPLv3)'), 'GPL-3.0-only');
  assert.equal(spdxFromKnownName('License :: OSI Approved :: GNU General Public License v3 or later (GPLv3+)'), 'GPL-3.0-or-later');
  assert.equal(spdxFromKnownName('License :: CC0 1.0 Universal (CC0 1.0) Public Domain Dedication'), 'CC0-1.0');
  assert.equal(spdxFromKnownName('perl_5', 'cpan'), 'Artistic-1.0-Perl OR GPL-1.0-or-later');
  assert.equal(spdxFromKnownName('apache_2_0', 'cpan'), 'Apache-2.0');
  assert.equal(spdxFromKnownName('The Apache Software License, Version 2.0'), 'Apache-2.0');
  assert.equal(spdxFromKnownName('Eclipse Public License - v 2.0'), 'EPL-2.0');
  assert.equal(spdxFromKnownName('https://www.apache.org/licenses/LICENSE-2.0'), 'Apache-2.0');
  assert.equal(spdxFromKnownName('http://www.eclipse.org/legal/epl-v10.html'), 'EPL-1.0');
  assert.equal(spdxFromKnownName('https://opensource.org/licenses/BSD-3-Clause'), 'BSD-3-Clause');
  assert.equal(spdxFromKnownName('https://spdx.org/licenses/MPL-2.0.html'), 'MPL-2.0');
  assert.equal(spdxFromKnownName('MIT License'), 'MIT');
  assert.equal(spdxFromKnownName('Apache License 2.0'), 'Apache-2.0');
  assert.equal(spdxFromKnownName('BSD 3-Clause "New" or "Revised" License'), 'BSD-3-Clause');
  // GNU names shared by deprecated identifiers resolve to the current ones.
  assert.equal(spdxFromKnownName('GNU General Public License v2.0 only'), 'GPL-2.0-only');
});

test('names match ignoring case, whitespace and a trailing period, and nothing else', () => {
  assert.equal(spdxFromKnownName('  license ::  osi approved ::\tmit license. '), 'MIT');
  assert.equal(spdxFromKnownName('THE APACHE SOFTWARE LICENSE,\n VERSION 2.0'), 'Apache-2.0');
  assert.equal(spdxFromKnownName('HTTP://APACHE.ORG/licenses/LICENSE-2.0/'), 'Apache-2.0');
  assert.equal(spdxFromKnownName('PERL_5', 'cpan'), 'Artistic-1.0-Perl OR GPL-1.0-or-later');
  for (const text of ['MIT Licence', 'The MIT License (MIT)', 'Apache 2.0', 'MIT', 'mit license, version 2',
    'https://www.apache.org/licenses/LICENSE-2.0?x', 'https://example.test/LICENSE-2.0', '']) {
    assert.equal(spdxFromKnownName(text), undefined, text);
  }
});

test('names that leave the license or its version open stay unmapped', () => {
  for (const classifier of ['Apache Software License', 'BSD License', 'Artistic License', 'GNU General Public License (GPL)',
    'GNU Lesser General Public License v2 (LGPLv2)', 'Sun Industry Standards Source License (SISSL)', 'Zope Public License']) {
    assert.equal(spdxFromKnownName('License :: OSI Approved :: ' + classifier), undefined, classifier);
  }
  for (const key of ['sun', 'open_source', 'restricted', 'unrestricted', 'unknown']) assert.equal(spdxFromKnownName(key, 'cpan'), undefined, key);
  // CPAN strings are a vocabulary of their own.
  assert.equal(spdxFromKnownName('bsd'), undefined);
  assert.equal(spdxFromKnownName('perl_5'), undefined);
  assert.equal(spdxFromKnownName('MIT License', 'cpan'), undefined);
});

test('a list maps whole or not at all, and SPDX expressions stay as they are', () => {
  assert.deepEqual(spdxLicenses(['MIT License', 'Apache-2.0 OR MIT', 'mit']), ['MIT', 'Apache-2.0 OR MIT', 'mit']);
  assert.deepEqual(spdxLicenses(['MIT License', 'Apache 2.0']), undefined);
  assert.deepEqual(spdxLicenses(['perl_5', 'mit'], 'cpan'), ['Artistic-1.0-Perl OR GPL-1.0-or-later', 'mit']);
  assert.deepEqual(spdxLicenses(['perl_5', 'open_source'], 'cpan'), undefined);
  assert.deepEqual(spdxLicenses([]), []);
});

test('a POM license takes its name and URL together, and a disagreement maps to nothing', () => {
  assert.equal(spdxFromPomLicense('Apache-2.0', ''), 'Apache-2.0');
  assert.equal(spdxFromPomLicense('The Apache Software License, Version 2.0', 'https://www.apache.org/licenses/LICENSE-2.0.txt'), 'Apache-2.0');
  assert.equal(spdxFromPomLicense('', 'https://opensource.org/licenses/MIT'), 'MIT');
  assert.equal(spdxFromPomLicense('Our own license', 'https://www.apache.org/licenses/LICENSE-2.0'), 'Apache-2.0');
  assert.equal(spdxFromPomLicense('MIT', 'https://www.apache.org/licenses/LICENSE-2.0'), undefined);
  assert.equal(spdxFromPomLicense('Apache 2', 'https://example.test/license'), undefined);
});

test('every table entry is a valid SPDX expression, and every bundled SPDX name maps to its identifier', () => {
  const names = Object.entries(spdx.names);
  assert.equal(names.length, 727);
  for (const [name, id] of names) {
    assert.equal(spdxFromKnownName(name), id, name);
    assert.equal(evaluateLicenseExpression(id, () => 'allowed'), 'allowed', id);
  }
  const cpan = ['agpl_3', 'apache_1_1', 'apache_2_0', 'artistic_1', 'artistic_2', 'bsd', 'freebsd', 'gfdl_1_2', 'gfdl_1_3',
    'gpl_1', 'gpl_2', 'gpl_3', 'lgpl_2_1', 'lgpl_3_0', 'mozilla_1_0', 'mozilla_1_1', 'perl_5', 'qpl_1_0', 'ssleay'];
  for (const key of cpan) {
    const id = spdxFromKnownName(key, 'cpan');
    assert.ok(id !== undefined && evaluateLicenseExpression(id, () => 'allowed') === 'allowed', key);
  }
  // mit, openssl and zlib are SPDX identifiers already.
  assert.deepEqual(spdxLicenses(['mit', 'openssl', 'zlib'], 'cpan'), ['mit', 'openssl', 'zlib']);
});
