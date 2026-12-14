import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { compositionRoot, inspectionPackagePrefix, packageOf, packages, reportPackagePrefix, sourceFiles } from './helpers/architecture-packages.js';
import { dependencies, imports, moduleOf } from './helpers/architecture-edges.js';
import type { Edge } from './helpers/architecture-edges.js';

const exceptions = resolve('src/test/resources/architecture/legacy-edges.txt');

function readsLockfiles(from: string, to: string): boolean {
  return from.startsWith(inspectionPackagePrefix + 'legal/')
    || from === inspectionPackagePrefix + 'security/npm-supply-chain.ts' && to === 'lockparse/json-spans.ts';
}

function allowed({ from, to, kind }: Edge): boolean {
  const origin = moduleOf(from);
  const target = moduleOf(to);
  const sharedModelType = kind === 'type' && origin === 'report/json/wire' && to.startsWith('core/model/');
  const summaryType = kind === 'type' && origin === 'api/git' && to === reportPackagePrefix + 'json/wire/summary-model.ts';
  const composesPlugins = from === compositionRoot && target === 'plugins';
  const exempt = sharedModelType || summaryType || composesPlugins || (target === 'lockparse' && readsLockfiles(from, to));
  const sameOrEntry = origin === target || (origin === 'entry' && target !== 'plugins');
  return sameOrEntry || exempt || (dependencies[origin]?.includes(target) ?? false);
}

function assertAcyclic(files: readonly string[], edges: readonly Edge[]): void {
  const outgoing = new Map(files.map(file => [file, [] as string[]]));
  for (const { from, to, kind } of edges) {
    if (kind === 'runtime') outgoing.get(from)!.push(to);
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  function visit(file: string): void {
    if (visited.has(file)) return;
    assert.ok(!visiting.has(file), `Runtime import cycle: ${[...visiting, file].join(' → ')}`);
    visiting.add(file);
    for (const target of outgoing.get(file)!) visit(target);
    visiting.delete(file);
    visited.add(file);
  }
  for (const file of files) visit(file);
}

test('module imports match their declared boundaries and runtime imports are acyclic', () => {
  const files = sourceFiles;
  assert.ok(packages.every(({ prefix }) => files.some(file => packageOf(file).prefix === prefix)), 'a package has no sources');
  const edges = imports(files);
  const actual = [...new Set(edges.filter(edge => !allowed(edge))
    .map(({ from, to, kind }) => `${kind} ${from} → ${to}`))].sort();
  const baseline = readFileSync(exceptions, 'utf8').split('\n').filter(Boolean).sort();
  assert.deepEqual(actual, baseline);
  assertAcyclic(files, edges);
});
