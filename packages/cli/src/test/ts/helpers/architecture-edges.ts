import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, posix, resolve } from 'node:path';
import { parse } from '@babel/parser';
import { traverseFast } from '@babel/types';
import type { Node } from '@babel/types';
import { assertEngineOwner, packageOf, packages, readSource, reportPackagePrefix, inspectionPackagePrefix } from './architecture-packages.js';
import type { Package } from './architecture-packages.js';

export const dependencies: Readonly<Record<string, readonly string[]>> = {
  core: [],
  advisories: ['core', 'lockparse'],
  registry: ['core', 'lockparse'],
  'actions-security': ['core'],
  dockerfile: ['core'],
  plugins: ['core'],
  // The cache folder is resolved in core, so the registry plugin shares it.
  'api/cache': ['core'],
  'api/files': ['core'],
  'api/git': ['api/cache', 'api/files', 'core', 'report/json'],
  'api/gh': ['core'],
  'api/import': ['api/files', 'core'],
  'api/process': ['api/cache', 'core', 'tool-process'],
  'report/json/wire': [],
  'report/json': ['core', 'report/json/wire'],
  'report/html/app': ['report/json/wire'],
  'report/html/site': ['core', 'report/json', 'report/json/wire'],
  'report/markdown': ['core'],
  compose: ['core', 'api/files', 'api/git', 'api/gh', 'api/import', 'api/process', 'report/json', 'report/json/wire'],
  cli: ['compose', 'core', 'api/cache', 'api/files', 'api/git', 'api/gh', 'api/import', 'report/json', 'report/json/wire', 'report/html/site',
    'report/markdown'],
  distributions: ['entry', 'compose', 'cli', 'plugins'],
};

export type Edge = { readonly from: string; readonly to: string; readonly kind: 'runtime' | 'type' };

export function moduleOf(file: string): string {
  if (file.startsWith(reportPackagePrefix)) file = 'report/' + file.slice(reportPackagePrefix.length);
  if (file.startsWith(inspectionPackagePrefix)) file = 'plugins/' + file.slice(inspectionPackagePrefix.length);
  if (!file.includes('/')) return 'entry';
  const parts = file.split('/');
  const prefix = Object.keys(dependencies).find(name => file.startsWith(name + '/'));
  return prefix ?? parts[0]!;
}

function assertImportPolicy(from: string, owner: Package, specifier: string): void {
  assertEngineOwner(owner, specifier, from);
  if (owner.name.startsWith('@repometry/language-') && owner.name !== '@repometry/language-javascript') {
    assert.ok(!specifier.startsWith('@repometry/core/internal/'), `Language provider imports core internals: ${from} to ${specifier}`);
  }
  if (moduleOf(from) === 'report/html/app') assert.ok(!isBuiltin(specifier), `Node import into the browser: ${from} to ${specifier}`);
  if (from.startsWith('core/')) {
    assert.ok(!/^(?:node:)?(?:fs|child_process|http|https|net|tls|dgram|dns|worker_threads)(?:\/|$)/.test(specifier),
      `Platform I/O in ${from}: ${specifier}`);
  }
  if (!from.startsWith('plugins/language-js/')) {
    assert.ok(!specifier.startsWith('@babel/'), `Babel dependency outside the language provider: ${from}`);
  }
}

type ModuleStatement = Extract<Node, { type: 'ImportDeclaration' | 'ExportNamedDeclaration' | 'ExportAllDeclaration' }>;

function isTypeOnly(statement: ModuleStatement): boolean {
  if (statement.type === 'ImportDeclaration') {
    return statement.importKind === 'type' || (statement.specifiers.length > 0
      && statement.specifiers.every(item => item.type === 'ImportSpecifier' && item.importKind === 'type'));
  }
  return statement.exportKind === 'type' || (statement.type === 'ExportNamedDeclaration' && statement.specifiers.length > 0
    && statement.specifiers.every(item => item.type === 'ExportSpecifier' && item.exportKind === 'type'));
}

export function imports(files: readonly string[]): Edge[] {
  const paths = new Set(files);
  const edges: Edge[] = [];
  for (const from of files) {
    const code = readSource(from);
    const owner = packageOf(from);
    const tree = parse(code, { sourceType: 'module', plugins: ['typescript', 'importAttributes'], createImportExpressions: true });

    function add(specifier: string | undefined, kind: Edge['kind']): void {
      if (specifier === undefined) return;
      assertImportPolicy(from, owner, specifier);
      const named = /^(@repometry\/[^/]+|repometry)(\/.*)?$/.exec(specifier);
      if (named) {
        const to = packageTarget(from, owner, named[1]!, named[2] ?? '');
        if (to !== undefined) {
          assert.ok(paths.has(to), `Unresolved package import from ${from} to ${specifier}`);
          edges.push({ from, to, kind });
        }
        return;
      }
      if (!specifier.startsWith('.') || !specifier.endsWith('.js')) return;
      const to = posix.normalize(posix.join(dirname(from), specifier.slice(0, -3) + '.ts'));
      assert.equal(packageOf(to).name, owner.name, `A relative import leaves ${owner.name}: ${from} to ${specifier}`);
      assert.ok(paths.has(to), `Unresolved internal import from ${from} to ${specifier}`);
      edges.push({ from, to, kind });
    }

    for (const statement of tree.program.body) {
      if (statement.type !== 'ImportDeclaration' && statement.type !== 'ExportNamedDeclaration'
        && statement.type !== 'ExportAllDeclaration') continue;
      add(statement.source?.value, isTypeOnly(statement) ? 'type' : 'runtime');
    }
    traverseFast(tree, node => {
      if (node.type === 'ImportExpression' && node.source.type === 'StringLiteral') add(node.source.value, 'runtime');
      if (node.type === 'TSImportType' && node.argument.type === 'StringLiteral') assertEngineOwner(owner, node.argument.value, from);
      if (node.type === 'TSExternalModuleReference') assertEngineOwner(owner, node.expression.value, from);
      if (node.type !== 'CallExpression' || node.callee.type !== 'Identifier' || node.callee.name !== 'require') return;
      const [argument] = node.arguments;
      if (argument?.type === 'StringLiteral') assertEngineOwner(owner, argument.value, from);
    });
  }
  return edges;
}

function packageTarget(from: string, owner: Package, name: string, subpath: string): string | undefined {
  const target = packages.find(entry => entry.name === name);
  assert.ok(target && target.rank < owner.rank, `${from} imports ${name} against the package direction`);
  assert.ok(owner.dependencies.includes(target.name), `${from} imports ${target.name}, which ${owner.name} does not declare`);
  if (subpath === '') return target.prefix + 'index.ts';
  const schema = /^\/internal\/schemas\/([a-z0-9-]+[.]schema)[.]json$/.exec(subpath);
  const schemaPattern = target.exports['./internal/schemas/*.json'];
  const resource = target.exports['.' + subpath] ??
    (schema && typeof schemaPattern === 'string' ? schemaPattern.replace('*', schema[1]!) : undefined);
  const destination = typeof resource === 'string' ? resource : (resource as { default?: string } | undefined)?.default;
  const moduleName = /^\.\/target\/main\/ts\/(.+)\.js$/.exec(destination ?? '')?.[1];
  if (moduleName !== undefined) return target.prefix + moduleName + '.ts';
  assert.ok(subpath.endsWith('.json') && typeof resource === 'string' && resource.startsWith('./target/main/resources/'),
    `Unresolved package import from ${from} to ${name}${subpath}`);
  const source = resource.replace('./target/main/resources/', 'src/main/resources/');
  assert.ok(existsSync(resolve(target.dir, source)), `Exported resource has no source: ${name}${subpath}`);
  return undefined;
}
