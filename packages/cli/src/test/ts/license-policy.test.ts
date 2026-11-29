import { declaredLicense } from '@repometry/core/internal/model/license-evidence.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { licenseDecision, licenseKind, licensePolicy } from '../../main/ts/plugins/legal/policy.js';

test('the three license policies use SPDX flags and narrower known license classes', () => {
  const cases = [
    ['MIT', 'allowed', 'allowed', 'allowed'],
    ['0BSD', 'allowed', 'allowed', 'allowed'],
    ['CC-BY-3.0', 'allowed', 'allowed', 'allowed'],
    ['MIT-CMU', 'allowed', 'allowed', 'allowed'],
    ['PDDL-1.0', 'allowed', 'allowed', 'allowed'],
    ['BlueOak-1.0.0', 'allowed', 'allowed', 'allowed'],
    ['curl', 'allowed', 'allowed', 'allowed'],
    ['Python-2.0.1', 'allowed', 'allowed', 'allowed'],
    ['Ruby', 'allowed', 'allowed', 'denied'],
    ['CPAL-1.0', 'allowed', 'denied', 'denied'],
    ['BSD-2-Clause-Views', 'denied', 'unclassified', 'unclassified'],
    ['CC0-1.0', 'allowed', 'allowed', 'allowed'],
    ['MPL-2.0', 'allowed', 'allowed', 'denied'],
    ['GPL-3.0-only', 'allowed', 'denied', 'denied'],
    ['AGPL-3.0-only', 'allowed', 'denied', 'denied'],
    ['BUSL-1.1', 'denied', 'denied', 'denied'],
  ] as const;
  const policies = (['open-source', 'weak-copyleft', 'permissive'] as const).map(policy => licensePolicy({ policy }));
  for (const [expression, ...expected] of cases) {
    assert.deepEqual(policies.map(policy => licenseDecision(expression, policy)), expected, expression);
  }
});

test('the OSI preset uses the SPDX approval flag for each operand', () => {
  const policy = licensePolicy({ policy: 'osi-approved' });
  assert.equal(licenseDecision('MIT AND BlueOak-1.0.0', policy), 'allowed');
  assert.equal(licenseDecision('CC-BY-3.0', policy), 'denied');
  assert.equal(licenseDecision('CC-BY-3.0 OR MIT', policy), 'allowed');
  assert.equal(licenseDecision('CC-BY-3.0 AND MIT', policy), 'denied');
  assert.equal(licenseDecision(undefined, policy), 'unknown');
  assert.equal(licenseDecision('MIT', licensePolicy({ policy: 'osi-approved', deny: ['MIT'] })), 'denied');
});

test('informational license kinds report satisfiable OSI alternatives and retain unknown evidence', () => {
  for (const [value, expected] of [
    ['MIT OR GPL-3.0-only', 'osi'], ['MIT OR LicenseRef-Private', 'osi'], ['MIT AND CC-BY-3.0', 'other'],
    ['CC-BY-3.0 AND LicenseRef-Private', 'unknown'], ['LicenseRef-Internal', 'unknown'], ['UnknownLicense', 'unknown'],
    [undefined, 'unknown'], ['UNLICENSED', 'other'],
  ] as const) assert.equal(licenseKind(value), expected);
});

test('SPDX expressions honor precedence and equivalent deprecated forms', () => {
  const policy = licensePolicy({ policy: 'permissive' });
  assert.equal(licenseDecision('MIT OR GPL-2.0 AND GPL-3.0', policy), 'allowed');
  assert.equal(licenseDecision('(MIT OR GPL-2.0) AND GPL-3.0', policy), 'denied');
  assert.equal(licenseDecision('GPL-2.0+ WITH Classpath-exception-2.0', policy), 'denied');
  assert.equal(licenseDecision('GPL-2.0-with-classpath-exception', policy), 'denied');
  assert.equal(licenseDecision('mit AND BSD-3-Clause', policy), 'allowed');
  for (const expression of ['MIT OR (', 'MIT OR UnknownLicense', 'MIT OR Apache-2.0!', 'MIT ORApache-2.0', 'MIT +', 'MIT WITH Missing', '(MIT) WITH Classpath-exception-2.0']) {
    assert.equal(licenseDecision(expression, policy), 'unknown', expression);
  }
  assert.equal(licenseDecision('MIT OR LicenseRef-Internal', policy), 'allowed');
  assert.equal(licenseDecision('MIT AND DocumentRef-company:LicenseRef-Internal', policy), 'unknown');
  assert.equal(licenseDecision('('.repeat(10000) + 'MIT' + ')'.repeat(10000), policy), 'unknown');
});

test('policy overrides use canonical SPDX IDs, with deny taking precedence', () => {
  const policy = licensePolicy({ policy: 'permissive', allow: ['mpl-2.0', 'GPL-2.0', 'MIT'], deny: ['MIT'] });
  assert.equal(licenseDecision('MPL-2.0', policy), 'allowed');
  assert.equal(licenseDecision('GPL-2.0-only', policy), 'allowed');
  assert.equal(licenseDecision('GPL-2.0-or-later', policy), 'denied');
  assert.equal(licenseDecision('MIT', policy), 'denied');
  assert.equal(licenseDecision('MIT OR ISC', policy), 'allowed');
  const unclassified = 'BSD-2-Clause-Views';
  assert.equal(licenseDecision(unclassified, licensePolicy({ policy: 'permissive', allow: [unclassified] })), 'allowed');
  assert.equal(licenseDecision(unclassified, licensePolicy({ policy: 'permissive', deny: [unclassified] })), 'denied');
  assert.equal(licenseDecision('MIT AND ' + unclassified, policy), 'denied');
  assert.equal(licenseDecision('ISC AND ' + unclassified, policy), 'unclassified');
  assert.equal(licenseDecision('ISC OR ' + unclassified, policy), 'allowed');
  assert.equal(licenseDecision('GPL-3.0-only OR ' + unclassified, policy), 'unclassified');
  assert.throws(() => licensePolicy({ allow: ['BUSL-1.1'] }), /source-available license BUSL-1\.1.*exceptions/);
  for (const allow of [[], ['CC-BY-3.0']]) {
    assert.throws(() => licensePolicy({ policy: 'osi-approved', allow }), /osi-approved.*allow.*exceptions/);
  }
  assert.throws(() => licensePolicy({ allow: ['bad identifier'] }), /SPDX/);
});

test('npm legacy license declarations retain the alternatives npm documents', () => {
  const policy = licensePolicy({ policy: 'permissive' });
  assert.equal(licenseDecision(declaredLicense({ type: 'ISC' }), policy), 'allowed');
  assert.equal(licenseDecision(declaredLicense([{ type: 'GPL-3.0' }, { type: 'MIT' }]), policy), 'allowed');
  assert.equal(licenseDecision(declaredLicense([{ type: 'MIT' }, {}]), policy), 'unknown');
  assert.equal(licenseDecision(declaredLicense('SEE LICENSE IN ./LICENSE'), policy), 'unknown');
  assert.equal(licenseDecision(declaredLicense('UNLICENSED'), policy), 'denied');
  assert.equal(licenseDecision(declaredLicense(undefined), policy), 'unknown');
});
