import type { ImportDeclaration, ImportSpecifier, Node, TSImportEqualsDeclaration } from '@babel/types';
import { memberName, propertyKey, unwrap, walk } from './js-security-nodes.js';

const tracked = new Set(['child_process', 'vm']);

export interface Imported {
  readonly module: string;
  readonly name: string;
}

/** Local names bound to child_process and vm, collected file-wide without scope analysis. */
export interface Bindings {
  readonly namespaces: Map<string, string>;
  readonly named: Map<string, Imported>;
}

export function collectBindings(ast: Node): Bindings {
  const bindings: Bindings = { namespaces: new Map(), named: new Map() };
  walk(ast, [], node => {
    if (node.type === 'ImportDeclaration') bindImport(node, bindings);
    else if (node.type === 'TSImportEqualsDeclaration') bindImportEquals(node, bindings);
    else if (node.type === 'VariableDeclarator' && node.init) bindDeclarator(node.id, unwrap(node.init), bindings);
  });
  return bindings;
}

function bindImport(node: ImportDeclaration, bindings: Bindings): void {
  const module = moduleName(node.source.value);
  if (module === undefined || node.importKind === 'type') return;
  for (const specifier of node.specifiers) {
    if (specifier.type !== 'ImportSpecifier') bindings.namespaces.set(specifier.local.name, module);
    else if (specifier.importKind !== 'type') bindings.named.set(specifier.local.name, { module, name: importedName(specifier) });
  }
}

function importedName(specifier: ImportSpecifier): string {
  return specifier.imported.type === 'Identifier' ? specifier.imported.name : specifier.imported.value;
}

function bindImportEquals(node: TSImportEqualsDeclaration, bindings: Bindings): void {
  if (node.moduleReference.type !== 'TSExternalModuleReference' || node.isExport) return;
  const module = moduleName(node.moduleReference.expression.value);
  if (module !== undefined) bindings.namespaces.set(node.id.name, module);
}

function bindDeclarator(id: Node, init: Node, bindings: Bindings): void {
  const module = requiredModule(init);
  if (module !== undefined) return bindRequired(id, module, bindings);
  if (id.type !== 'Identifier') return;
  const imported = init.type === 'CallExpression' ? resolvePromisified(init, bindings)
    : init.type === 'Identifier' ? undefined : resolveImport(init, bindings);
  if (imported) bindings.named.set(id.name, imported);
}

/** `const cp = require('child_process')` or `const { exec: run } = require('child_process')`. */
function bindRequired(id: Node, module: string, bindings: Bindings): void {
  if (id.type === 'Identifier') bindings.namespaces.set(id.name, module);
  if (id.type !== 'ObjectPattern') return;
  for (const property of id.properties) {
    if (property.type !== 'ObjectProperty') continue;
    const name = propertyKey(property);
    const value = property.value.type === 'AssignmentPattern' ? property.value.left : property.value;
    if (name !== undefined && value.type === 'Identifier') bindings.named.set(value.name, { module, name });
  }
}

function resolvePromisified(call: Extract<Node, { type: 'CallExpression' }>, bindings: Bindings): Imported | undefined {
  const [argument] = call.arguments;
  const callee = unwrap(call.callee);
  const name = callee.type === 'Identifier' ? callee.name : memberName(callee);
  if (argument === undefined || name !== 'promisify') return undefined;
  const target = unwrap(argument);
  return target.type === 'OptionalMemberExpression' ? undefined : resolveImport(target, bindings);
}

export function resolveImport(node: Node, bindings: Bindings): Imported | undefined {
  if (node.type === 'Identifier') return bindings.named.get(node.name);
  const name = memberName(node);
  if (name === undefined || (node.type !== 'MemberExpression' && node.type !== 'OptionalMemberExpression')) return undefined;
  const object = unwrap(node.object);
  const module = object.type === 'Identifier' ? bindings.namespaces.get(object.name) : requiredModule(object);
  return module === undefined ? undefined : { module, name };
}

/** The tracked module that `require('x')` or `await import('x')` loads, if any. */
function requiredModule(node: Node): string | undefined {
  const call = node.type === 'AwaitExpression' ? unwrap(node.argument) : node;
  if (call.type !== 'CallExpression') return undefined;
  const isLoader = (call.callee.type === 'Identifier' && call.callee.name === 'require') || call.callee.type === 'Import';
  const [specifier] = call.arguments;
  return isLoader && specifier?.type === 'StringLiteral' ? moduleName(specifier.value) : undefined;
}

function moduleName(specifier: string): string | undefined {
  const name = specifier.startsWith('node:') ? specifier.slice(5) : specifier;
  return tracked.has(name) ? name : undefined;
}
