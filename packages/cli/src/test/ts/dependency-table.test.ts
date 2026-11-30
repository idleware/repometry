import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeDependencyAsset, encodeDependencyAsset } from '../../main/ts/report/json/wire/dependency-table.js';
import { dependenciesSchema } from '../../main/ts/report/json/wire/inspection-details-model.js';
import type { DependencyAsset } from '../../main/ts/report/json/wire/inspection-details-model.js';

const root = 'pkg:sample/project';
const group = 'native\tgroup\npackages\t2\r\\end';
const first = { name: 'alpha', version: '', id: 'a0', source: 'file', groups: [group, 'dev'], license: 'MIT', licenseKind: 'osi',
  direct: false, hasIntegrity: false, installScripts: true, deprecated: '', line: 3, endLine: 8 } as const;
const second = { name: 'alpha', version: '1', id: 'a1', groups: ['dev'], licenseKind: 'unknown', overlongLicense: true, line: 10, endLine: 10 } as const;
const last = { name: 'βeta\\\t\r\n', id: 'b', source: 'registry', groups: [], license: 'BUSL-1.1', licenseKind: 'other',
  direct: true, hasIntegrity: true, installScripts: false, deprecated: 'Use another\nversion\tsoon.', line: 1, endLine: 1 } as const;
const asset: DependencyAsset = { schema: dependenciesSchema, inputs: [{ path: 'project\\name\tfile\n', ecosystem: 'Composer', facts: ['direct', 'integrity', 'edges', 'license'],
  groups: [{ name: group, count: 1 }, { name: 'dev', count: 2 }], licenseKinds: { osi: 1, other: 1, unknown: 1 },
  packages: [last, second, first], lockfile: { format: 'composer', ecosystem: 'composer', roots: [root],
    edges: [{ from: root, to: 'a0' }, { from: 'a0', to: 'b' }], losses: ['integrity', 'resolution'] },
}, {
  path: 'inventory.spdx.json', ecosystem: 'Unknown', format: 'spdx', unverified: true, facts: ['license'], groups: [],
  licenseKinds: { osi: 0, other: 0, unknown: 0 }, packages: [],
}] };

test('the versioned table round trips packages, recorded flags, native labels, escaping and graph references', () => {
  const text = encodeDependencyAsset(asset);
  assert.ok(text.startsWith(`${dependenciesSchema}\ninputs\t2\n`));
  assert.ok(text.includes('packages\t3\nalpha\t'));
  assert.ok(text.includes('native\\tgroup\\npackages\\t2\\r\\\\end'));
  assert.ok(text.includes('edges\t2\n-1\t0\n0\t2\n'));
  const [input, sbom] = asset.inputs;
  const expected = { ...asset, inputs: [{ ...input, packages: [first, second, last] }, sbom] };
  const decoded = decodeDependencyAsset(text);
  assert.deepEqual(decoded, expected);
  assert.equal(encodeDependencyAsset(decoded), text);
  assert.ok(!Object.hasOwn(decoded.inputs[0]!.packages[1]!, 'direct'));
  assert.ok(!Object.hasOwn(decoded.inputs[0]!.packages[2]!, 'version'));
});

test('the table rejects malformed framing, escapes and dangling references', () => {
  const text = encodeDependencyAsset(asset);
  for (const damaged of [text.replace(dependenciesSchema, 'urn:repometry:schema:viewer-dependencies:1'),
    text.replace('facts\t4\ndirect\n', 'facts\t4\nmisspelled\n'), text.replace('packages\t3\n', 'packages\t99999999\n'), text.replace('native\\tgroup', 'native\\qgroup'),
    text.replace('edges\t2\n-1\t0\n', 'edges\t2\n-2\t0\n'), text.replace('\n', '\r\n'), text + '\n', text.slice(0, -2)]) {
    assert.throws(() => decodeDependencyAsset(damaged), /Invalid dependency asset/);
  }
});

test('advisory rows keep the CVSS score with one decimal and leave it out when the advisory has none', () => {
  const advisories = [
    { id: 'GHSA-a', alias: 'CVE-2026-1', level: 'medium', cvss: 6.3, summary: 'Scored', url: 'https://example.test/a', fixed: ['2.0.0'] },
    { id: 'GHSA-b', level: 'medium', summary: 'Unscored', url: 'https://example.test/b', fixed: [] },
    { id: 'GHSA-c', level: 'critical', cvss: 10, summary: 'Top', url: 'https://example.test/c', fixed: ['1.0.1', '2.0.1'] },
  ] as const;
  const asset = { schema: dependenciesSchema, advisories, inputs: [] } as unknown as DependencyAsset;
  assert.deepEqual(decodeDependencyAsset(encodeDependencyAsset(asset)).advisories, advisories);
  const text = encodeDependencyAsset(asset);
  assert.throws(() => decodeDependencyAsset(text.replace('\t6.3\t', '\t11.0\t')), /advisory row/);
  assert.throws(() => decodeDependencyAsset(text.replace('\t6.3\t', '\t6.25\t')), /advisory row/);
});
