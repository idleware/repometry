import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { parse } from '@babel/parser';
import { traverseFast } from '@babel/types';
import type { Node } from '@babel/types';
import { workspaces } from './helpers/architecture-packages.js';
import type { DependencyField } from './helpers/architecture-packages.js';

function resolveCall(node: Node): boolean {
  if (node.type !== 'MemberExpression' || node.computed || node.property.type !== 'Identifier'
    || node.property.name !== 'resolve') return false;
  const receiver = node.object;
  return (receiver.type === 'Identifier' && receiver.name === 'require')
    || (receiver.type === 'MetaProperty' && receiver.meta.name === 'import' && receiver.property.name === 'meta');
}

function moduleSpecifier(node: Node): string | undefined {
  switch (node.type) {
    case 'ImportDeclaration':
    case 'ExportNamedDeclaration':
    case 'ExportAllDeclaration':
      return node.source?.value;
    case 'ImportExpression':
      return node.source.type === 'StringLiteral' ? node.source.value : undefined;
    case 'TSImportType':
      return node.argument.type === 'StringLiteral' ? node.argument.value : undefined;
    case 'TSExternalModuleReference':
      return node.expression.value;
    case 'CallExpression': {
      const [argument] = node.arguments;
      const requireCall = node.callee.type === 'Identifier' && node.callee.name === 'require';
      return argument?.type === 'StringLiteral' && (requireCall || resolveCall(node.callee)) ? argument.value : undefined;
    }
  }
  return undefined;
}

function moduleReferences(source: string): string[] {
  const references: string[] = [];
  const tree = parse(source, { sourceType: 'module', plugins: ['typescript', 'importAttributes'], createImportExpressions: true });
  traverseFast(tree, node => {
    const specifier = moduleSpecifier(node);
    if (specifier !== undefined) references.push(specifier);
  });
  return references;
}

function internalImportTarget(specifier: string): string | undefined {
  return /^(.+?)\/internal(?:\/|$)/.exec(specifier)?.[1];
}

test('the internal import counter reads module references and counts each target path per package pair once', () => {
  const references = moduleReferences(`
    import type { Run } from '@repometry/core/internal/engine/run.js';
    export * from '@repometry/report/internal/json/summary.js';
    type Issue = import('@repometry/core/internal/model/finding.js').Issue;
    const load = () => import('@repometry/inspections/internal/coverage/coverage.js');
    import adapter = require('@repometry/tool-process/internal/adapter.js');
    const direct = require('@repometry/core/internal/model/finding.js');
    const resolved = require.resolve('@repometry/report/internal/json/summary.js');
    const path = import.meta.resolve('@repometry/cli/internal/api');
    import { example } from '@repometry/core';
    const note = '@repometry/registry/internal/config.js';
    // import '@repometry/registry/internal/config.js';
  `);
  const targets = references.flatMap(reference => internalImportTarget(reference) ?? []);
  assert.deepEqual(targets.sort(), [
    '@repometry/cli', '@repometry/core', '@repometry/core', '@repometry/core', '@repometry/inspections',
    '@repometry/report', '@repometry/report', '@repometry/tool-process',
  ]);
  assert.deepEqual(distinctInternalImports(references.map(specifier => ({ owner: '@repometry/all', specifier }))), {
    '@repometry/all → @repometry/cli': 1,
    '@repometry/all → @repometry/core': 2,
    '@repometry/all → @repometry/inspections': 1,
    '@repometry/all → @repometry/report': 1,
    '@repometry/all → @repometry/tool-process': 1,
  });
});

const workspacePackages = new Map(workspaces.map(workspace => {
  const dir = resolve('../..', workspace);
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as
    { name: string; exports?: Record<string, unknown> } & Partial<Record<DependencyField, Record<string, string>>>;
  return [manifest.name, { manifest, source: join(dir, 'src/main/ts') }];
}));

const workspaceReferences = [...workspacePackages].flatMap(([owner, { source }]) => {
  if (!existsSync(source)) return [];
  return readdirSync(source, { recursive: true, encoding: 'utf8' }).filter(file => /\.[cm]?tsx?$/.test(file))
    .flatMap(file => moduleReferences(readFileSync(join(source, file), 'utf8')).map(specifier => ({ owner, file, specifier })));
});

function distinctInternalImports(references: readonly { readonly owner: string; readonly specifier: string }[]): Record<string, number> {
  const targets = new Map<string, Set<string>>();
  for (const { owner, specifier } of references) {
    const target = internalImportTarget(specifier);
    if (target === undefined || target === owner || !workspacePackages.has(target)) continue;
    const pair = owner + ' → ' + target;
    const paths = targets.get(pair) ?? new Set<string>();
    paths.add(specifier);
    targets.set(pair, paths);
  }
  return Object.fromEntries([...targets].map(([pair, paths]) => [pair, paths.size]));
}

test('distinct internal import paths between workspace packages match the baseline exactly', () => {
  const baseline = JSON.parse(readFileSync(resolve('src/test/resources/architecture/internal-imports.json'), 'utf8')) as Record<string, number>;
  assert.deepEqual(distinctInternalImports(workspaceReferences), baseline, 'Update the baseline when changing the set of imported internal paths');
});

test('Core, Report and Inspections declare every internal JavaScript import', () => {
  for (const name of ['@repometry/core', '@repometry/report', '@repometry/inspections']) {
    const exports = workspacePackages.get(name)!.manifest.exports ?? {};
    const wildcards = Object.keys(exports).filter(path => /^\.\/internal\/.*\*.*\.js$/.test(path));
    assert.deepEqual(wildcards, ['./internal/*.js'], name);
    assert.deepEqual(exports['./internal/*.js'], {
      'repometry-dev': { types: './target/main/ts/*.d.ts', default: './target/main/ts/*.js' },
    }, name);
    const undeclared = workspaceReferences
      .filter(({ specifier }) => specifier.startsWith(name + '/internal/') && specifier.endsWith('.js'))
      .filter(({ specifier }) => !Object.hasOwn(exports, '.' + specifier.slice(name.length)));
    assert.deepEqual(undeclared, []);
  }
});

test('CLI report imports use first-party entries or an existing asset or format path', () => {
  const internal = '@repometry/report/internal/';
  const entry = /^(?:inspection|projections|site|store|wire)\.js$/;
  const direct = workspaceReferences.filter(({ owner }) => owner === '@repometry/cli')
    .filter(({ specifier }) => specifier.startsWith(internal))
    .map(({ file, specifier }) => [file, specifier.slice(internal.length)] as const)
    .filter(([, path]) => !entry.test(path))
    .map(([file, path]) => file + ' → ' + path).sort();
  assert.deepEqual(direct, [
    'cli/run.ts → markdown/pull-review.js',
    'compose/built-ins.ts → schemas/report-v2.schema.json',
  ]);
});

test('CLI use cases and built-in inspections use named Core entries', () => {
  const core = '@repometry/core/internal/';
  const steps = /^(?:usecases\/|engine\/(?:execute|plan)\.js$)/;
  const references = workspaceReferences.filter(({ specifier }) => specifier.startsWith(core));
  const cliSteps = references.filter(({ owner }) => owner === '@repometry/cli')
    .filter(({ specifier }) => steps.test(specifier.slice(core.length)));
  const inspectionEntries = references.filter(({ owner }) => owner === '@repometry/inspections')
    .map(({ specifier }) => specifier);
  assert.deepEqual(cliSteps, []);
  assert.deepEqual([...new Set(inspectionEntries)], [core + 'inspection-plugin.js']);
});

const pluginFacades = new Set([
  '@repometry/core/internal/dependencies.js', '@repometry/core/internal/inputs.js', '@repometry/core/internal/language.js',
]);

test('plugin packages use declared public entries and explicit first-party facades', () => {
  const plugin = /^@repometry\/(?:lint-.+|language-.+|advisories|registry|actions-security|dockerfile|tree-sitter)$/;
  const violations = workspaceReferences.flatMap(({ owner, file, specifier }) => {
    if (!plugin.test(owner)) return [];
    const named = /^(@[^/]+\/[^/]+|[^/]+)(\/.*)?$/.exec(specifier);
    const target = named?.[1];
    if (target === undefined || target === owner || !workspacePackages.has(target)) return [];
    const { manifest } = workspacePackages.get(owner)!;
    const declared = [manifest.dependencies, manifest.optionalDependencies, manifest.peerDependencies]
      .some(dependencies => Object.hasOwn(dependencies ?? {}, target));
    const entry = '.' + (named?.[2] ?? '');
    const exported = Object.hasOwn(workspacePackages.get(target)!.manifest.exports ?? {}, entry);
    const allowed = internalImportTarget(specifier) === undefined || pluginFacades.has(specifier);
    return declared && exported && allowed ? [] : [owner + '/' + file + ' imports ' + specifier];
  });
  assert.deepEqual(violations, []);
});
