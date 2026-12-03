import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeDependencyAsset, dependencyIndexSchema, dependencyPartSchema, dependencyParts } from '@repometry/report/internal/json/wire/dependency-table.js';
import { dependenciesSchema } from '@repometry/report/internal/json/wire/inspection-details-model.js';
import type { DependencyAsset, DependencyPackage } from '@repometry/report/internal/json/wire/inspection-details-model.js';
import { decodeDependencies, encodeDependencies } from './helpers/dependency-files.js';

type Input = DependencyAsset['inputs'][number];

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
    edges: [{ from: root, to: 'a0' }, { from: 'a0', to: 'b' }, { from: 'a0', to: 'a1' }], losses: ['integrity', 'resolution'] },
}, {
  path: 'inventory.spdx.json', ecosystem: 'Unknown', format: 'spdx', unverified: true, facts: ['license'], groups: [],
  licenseKinds: { osi: 0, other: 0, unknown: 0 }, packages: [],
}] };

test('the index and its part round trip packages, recorded flags, native labels, escaping and graph references', () => {
  const files = encodeDependencies(asset);
  assert.ok(files.index.startsWith(`${dependencyIndexSchema}\n${dependenciesSchema}\ninputs\t2\n`));
  assert.equal(files.parts.size, 1);
  const [part] = files.parts.values();
  assert.ok(part!.startsWith(`${dependencyPartSchema}\n`));
  assert.ok(part!.includes('native\\tgroup\\npackages\\t2\\r\\\\end'));
  // Parts follow the lockfile's lines, and an edge names its target by name where one package with an id has it.
  assert.ok(part!.includes('packages\t3\nβeta\\\\\\t\\r\\n\t'));
  assert.ok(part!.includes('edges\t1\n1\t=βeta\\\\\\t\\r\\n\t#a1\n'));
  assert.ok(files.index.includes('root-edges\t1\n0\t#a0\n'));
  const [input, sbom] = asset.inputs;
  const expected = { ...asset, inputs: [{ ...input, packages: [first, second, last] }, sbom] };
  const decoded = decodeDependencies(files);
  assert.deepEqual(decoded, expected);
  assert.deepEqual(encodeDependencies(decoded), files);
  assert.ok(!Object.hasOwn(decoded.inputs[0]!.packages[1]!, 'direct'));
  assert.ok(!Object.hasOwn(decoded.inputs[0]!.packages[2]!, 'version'));
});

test('the index and its parts reject malformed framing, escapes, dangling references and missing parts', () => {
  const files = encodeDependencies(asset);
  const [name, part] = [...files.parts][0]!;
  const index = (damaged: string) => () => decodeDependencyAsset(damaged, files.parts);
  const piece = (damaged: string) => () => decodeDependencyAsset(files.index, new Map([[name!, damaged]]));
  for (const damaged of [files.index.replace(dependenciesSchema, 'urn:repometry:schema:viewer-dependencies:1'),
    files.index.replace(dependencyIndexSchema, dependencyPartSchema), files.index.replace('facts\t4\ndirect\n', 'facts\t4\nmisspelled\n'),
    files.index.replace('root-edges\t1\n0\t', 'root-edges\t1\n1\t'), files.index.replace('\t#a0\n', '\t#missing\n'),
    files.index.replace(name!, '0'.repeat(64)), files.index.replace(name!, 'part'), files.index.replace('\n', '\r\n'), files.index + '\n',
    files.index.slice(0, -2)]) {
    assert.throws(index(damaged), /Invalid dependency asset/);
  }
  for (const damaged of [part!.replace(dependencyPartSchema, dependencyIndexSchema), part!.replace('packages\t3\n', 'packages\t99999999\n'),
    part!.replace('native\\tgroup', 'native\\qgroup'), part!.replace('\t#a1', '\t=alpha'), part!.replace('\t#a1', '\ta1'),
    part!.replace('edges\t1\n1\t', 'edges\t1\n9\t'), part!.replace('\n', '\r\n'), part! + '\n', part!.slice(0, -2)]) {
    assert.throws(piece(damaged), /Invalid dependency asset/);
  }
  assert.throws(() => decodeDependencyAsset(files.index, new Map()), /Invalid dependency asset part/);
  assert.throws(() => dependencyParts('not an index\n'), /Invalid dependency asset schema/);
});

test('advisory rows keep the CVSS score with one decimal and leave it out when the advisory has none', () => {
  const advisories = [
    { id: 'GHSA-a', alias: 'CVE-2026-1', level: 'medium', cvss: 6.3, summary: 'Scored', url: 'https://example.test/a', fixed: ['2.0.0'] },
    { id: 'GHSA-b', level: 'medium', summary: 'Unscored', url: 'https://example.test/b', fixed: [] },
    { id: 'GHSA-c', level: 'critical', cvss: 10, summary: 'Top', url: 'https://example.test/c', fixed: ['1.0.1', '2.0.1'] },
  ] as const;
  const scanned = { schema: dependenciesSchema, advisories, inputs: [] } as unknown as DependencyAsset;
  const files = encodeDependencies(scanned);
  assert.deepEqual(decodeDependencies(files).advisories, advisories);
  assert.throws(() => decodeDependencies({ ...files, index: files.index.replace('\t6.3\t', '\t11.0\t') }), /advisory row/);
  assert.throws(() => decodeDependencies({ ...files, index: files.index.replace('\t6.3\t', '\t6.25\t') }), /advisory row/);
});

const item = (index: number): DependencyPackage => ({ name: `package-${index}`, version: '1.0.0', id: `p${index}@1.0.0`,
  groups: [], licenseKind: 'osi', license: 'MIT', line: index * 4 + 1, endLine: index * 4 + 3 });

/** A lockfile of `count` packages, each three lines long and depending on the next, the project on the first. */
function lockfile(count: number, change: (item: DependencyPackage, index: number) => DependencyPackage = entry => entry): Input {
  return listed(Array.from({ length: count }, (_, index) => change(item(index), index)));
}

/** The packages one after another in this order, a blank line between them. */
function listed(packages: readonly DependencyPackage[]): Input {
  const count = packages.length;
  let line = 1;
  const placed = packages.map(item => {
    const length = item.endLine - item.line + 1;
    const moved = { ...item, line, endLine: line + length - 1 };
    line += length + 1;
    return moved;
  });
  return { path: 'yarn.lock', ecosystem: 'npm', facts: ['edges', 'license'], groups: [], licenseKinds: { osi: count, other: 0, unknown: 0 },
    packages: placed, lockfile: { format: 'yarn', ecosystem: 'npm', roots: ['project'], losses: [],
      edges: [{ from: 'project', to: placed[0]!.id! }, ...placed.slice(1).map((item, index) => ({ from: placed[index]!.id!, to: item.id! }))] } };
}

const inventory = (...inputs: Input[]): DependencyAsset => ({ schema: dependenciesSchema, inputs });
const added = (before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>) => [...after.keys()].filter(name => !before.has(name));

test('part boundaries depend on package names alone, so the same lockfile cuts the same way every time', () => {
  const files = encodeDependencies(inventory(lockfile(1000)));
  assert.ok(files.parts.size > 4 && files.parts.size < 40, String(files.parts.size));
  assert.deepEqual(encodeDependencies(inventory(lockfile(1000))), files);
  // Parts are listed in line order and hold the packages in that order.
  const decoded = decodeDependencies(files).inputs[0]!;
  assert.deepEqual(decoded, { ...lockfile(1000), packages: [...lockfile(1000).packages].sort((a, b) => a.name < b.name ? -1 : 1) });
});

test('a version bump rewrites the one part that holds the package, and the parts depending on it stay', () => {
  const before = encodeDependencies(inventory(lockfile(1000)));
  const bump = (item: DependencyPackage) => item.name === 'package-500' ? { ...item, version: '2.0.0', id: 'p500@2.0.0' } : item;
  const after = encodeDependencies(inventory(lockfile(1000, bump)));
  assert.equal(added(before.parts, after.parts).length, 1);
  assert.equal(after.parts.size, before.parts.size);
  const graph = decodeDependencies(after).inputs[0]!.lockfile!;
  assert.ok(graph.edges.some(edge => edge.from === 'p499@1.0.0' && edge.to === 'p500@2.0.0'));
});

test('a package added or grown in the middle moves the lines after it without rewriting their parts', () => {
  const before = encodeDependencies(inventory(lockfile(1000)));
  const grown = encodeDependencies(inventory(lockfile(1000, (item, index) => index === 300 ? { ...item, endLine: item.endLine + 7 } : item)));
  assert.equal(added(before.parts, grown.parts).length, 1);
  const shifted = decodeDependencies(grown).inputs[0]!.packages.find(item => item.name === 'package-999')!;
  assert.equal(shifted.line, 999 * 4 + 1 + 7);
  const list = lockfile(1000).packages;
  const longer = encodeDependencies(inventory(listed([...list.slice(0, 301), { ...item(1000), name: 'package-300a' }, ...list.slice(301)])));
  // The new package joins its neighbour's part, whose edge now points to it; the parts around keep their bytes.
  assert.ok(added(before.parts, longer.parts).length <= 3);
  assert.ok(added(longer.parts, before.parts).length <= 2);
});

test('a chain runs through parts: edges name targets in other parts, by name or, where a name repeats, by id', () => {
  const twice = lockfile(300, (item, index) => index === 250 ? { ...item, name: 'package-10', version: '9.0.0', id: 'p10@9.0.0' } : item);
  const files = encodeDependencies(inventory(twice));
  assert.ok(files.parts.size > 1);
  const decoded = decodeDependencies(files).inputs[0]!;
  assert.deepEqual(decoded.lockfile!.edges.map(({ from, to }) => `${from}>${to}`).sort(), twice.lockfile!.edges.map(({ from, to }) => `${from}>${to}`).sort());
  const text = [...files.parts.values()].join('');
  assert.ok(text.includes('\t#p10@1.0.0') && text.includes('\t#p10@9.0.0') && text.includes('\t=package-299'));
});

test('an empty inventory, and a lockfile with no packages read, need no parts', () => {
  const empty = encodeDependencies(inventory());
  assert.equal(empty.parts.size, 0);
  assert.deepEqual(decodeDependencies(empty), inventory());
  const unread: Input = { path: 'package-lock.json', ecosystem: 'npm', unverified: true, facts: [], groups: [],
    licenseKinds: { osi: 0, other: 0, unknown: 0 }, packages: [] };
  const files = encodeDependencies(inventory(unread, lockfile(10)));
  assert.equal(dependencyParts(files.index).length, files.parts.size);
  assert.deepEqual(decodeDependencies(files).inputs[0], unread);
});

test('two lockfiles with the same packages share their parts', () => {
  const files = encodeDependencies(inventory(lockfile(200), { ...lockfile(200), path: 'nested/yarn.lock' }));
  const single = encodeDependencies(inventory(lockfile(200)));
  assert.deepEqual([...files.parts.keys()], [...single.parts.keys()]);
  assert.equal(dependencyParts(files.index).length, single.parts.size);
  assert.deepEqual(decodeDependencies(files).inputs.map(input => input.packages.length), [200, 200]);
});
