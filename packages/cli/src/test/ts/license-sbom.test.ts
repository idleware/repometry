import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readSbom } from '../../main/ts/plugins/legal/sbom.js';

test('CycloneDX 1.4–1.6 discovers nested components and reads license choice and testing scope', () => {
  for (const specVersion of ['1.4', '1.5', '1.6']) {
    const doc = { bomFormat: 'CycloneDX', specVersion, metadata: { component: { name: 'root', 'bom-ref': 'app' } },
      components: [
        { name: 'root', 'bom-ref': 'app' },
        { name: 'dep', group: '@scope', version: '1.2.0', licenses: [{ expression: 'MIT OR GPL-3.0-only' }],
          components: [{ name: 'test', scope: 'excluded', licenses: [{ license: { id: 'BUSL-1.1' } }] }] },
        { name: 'conflict', licenses: [{ license: { id: 'MIT' } }, { license: { id: 'GPL-3.0-only' } }] },
      ] };
    const json = JSON.stringify(doc, null, 2);
    const rows = readSbom('cyclonedx', json);
    assert.deepEqual(rows.map(row => [row.name, row.version, row.license, row.groups]), [
      ['@scope/dep', '1.2.0', 'MIT OR GPL-3.0-only', []], ['test', undefined, 'BUSL-1.1', ['excluded']],
      ['conflict', undefined, 'MIT, GPL-3.0-only', []],
    ]);
    assert.ok(rows[1]!.line > rows[0]!.line && rows[1]!.endLine < rows[0]!.endLine);
    assert.ok(rows[2]!.line > rows[0]!.endLine);
  }
});

test('SPDX 2.3 uses declared expressions and checks dependencies when a runtime relationship is also present', () => {
  const json = JSON.stringify({ spdxVersion: 'SPDX-2.3', documentDescribes: ['SPDXRef-app'],
    packages: [
      { SPDXID: 'SPDXRef-app', name: 'app', licenseDeclared: 'UNLICENSED' },
      { SPDXID: 'SPDXRef-package', name: 'pkg', versionInfo: '2.3', licenseDeclared: 'NOASSERTION', licenseConcluded: 'MIT' },
      { SPDXID: 'SPDXRef-dev', name: 'dev', licenseDeclared: 'BSD-3-Clause' },
    ], relationships: [
      { spdxElementId: 'SPDXRef-dev', relationshipType: 'DEV_DEPENDENCY_OF', relatedSpdxElement: 'SPDXRef-app' },
      { spdxElementId: 'SPDXRef-package', relationshipType: 'DEV_DEPENDENCY_OF', relatedSpdxElement: 'SPDXRef-app' },
      { spdxElementId: 'SPDXRef-package', relationshipType: 'RUNTIME_DEPENDENCY_OF', relatedSpdxElement: 'SPDXRef-app' },
    ] }, null, 2);
  const rows = readSbom('spdx', json);
  assert.deepEqual(rows.map(row => [row.name, row.version, row.license, row.groups]), [
    ['pkg', '2.3', 'NOASSERTION', ['DEV_DEPENDENCY_OF', 'RUNTIME_DEPENDENCY_OF']], ['dev', undefined, 'BSD-3-Clause', ['DEV_DEPENDENCY_OF']],
  ]);
  for (const row of rows) assert.ok(row.endLine >= row.line && row.line >= 1);
});

test('unsupported SBOM versions and XML are rejected', () => {
  assert.throws(() => readSbom('cyclonedx', '{"bomFormat":"CycloneDX","specVersion":"1.7"}'), /1.4/);
  assert.throws(() => readSbom('spdx', '{"spdxVersion":"SPDX-3.0"}'), /2.3/);
  assert.throws(() => readSbom('cyclonedx', '<bom/>'));
});

test('a CycloneDX license name that names one known license reads as its SPDX id; others stay as declared', () => {
  const doc = { bomFormat: 'CycloneDX', specVersion: '1.6', components: [
    { name: 'named', licenses: [{ license: { name: 'The Apache Software License, Version 2.0' } }] },
    { name: 'full', licenses: [{ license: { name: 'MIT License' } }] },
    { name: 'linked', licenses: [{ license: { name: 'Custom', url: 'https://www.apache.org/licenses/LICENSE-2.0' } }] },
    { name: 'unknown', licenses: [{ license: { name: 'Apache 2.0' } }] },
  ] };
  const rows = readSbom('cyclonedx', JSON.stringify(doc, null, 2));
  assert.deepEqual(rows.map(({ name, license }) => [name, license]),
    [['named', 'Apache-2.0'], ['full', 'MIT'], ['linked', 'Custom'], ['unknown', 'Apache 2.0']]);
});
