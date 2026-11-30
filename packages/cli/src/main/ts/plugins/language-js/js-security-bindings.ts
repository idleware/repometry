import type { Expression, Node } from '@babel/types';
import { children } from './function-facts.js';

const tracked = new Set(['child_process', 'vm']);
const wrappers = new Set(['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression', 'TSTypeAssertion',
  'ParenthesizedExpression', 'TypeCastExpression']);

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
    if (node.type === 'ImportDeclaration') {
      const module = moduleName(node.source.value);
      if (module === undefined || node.importKind === 'type') return;
      for (const specifier of node.specifiers) {
        if (specifier.type === 'ImportSpecifier') {
          if (specifier.importKind === 'type') continue;
          const name = specifier.imported.type === 'Identifier' ? specifier.imported.name : specifier.imported.value;
          bindings.named.set(specifier.local.name, { module, name });
        } else {
          bindings.namespaces.set(specifier.local.name, module);
        }
      }
    } else if (node.type === 'TSImportEqualsDeclaration' && node.moduleReference.type === 'TSExternalModuleReference') {
      const module = moduleName(node.moduleReference.expression.value);
      if (module !== undefined && !node.isExport) bindings.namespaces.set(node.id.name, module);
    } else if (node.type === 'VariableDeclarator' && node.init) {
      bindDeclarator(node.id, unwrap(node.init), bindings);
    }
  });
  return bindings;
}

function bindDeclarator(id: Node, init: Node, bindings: Bindings): void {
  const module = requiredModule(init);
  if (module !== undefined) {
    if (id.type === 'Identifier') bindings.namespaces.set(id.name, module);
    if (id.type !== 'ObjectPattern') return;
    for (const property of id.properties) {
      if (property.type !== 'ObjectProperty') continue;
      const name = propertyKey(property);
      const value = property.value.type === 'AssignmentPattern' ? property.value.left : property.value;
      if (name !== undefined && value.type === 'Identifier') bindings.named.set(value.name, { module, name });
    }
    return;
  }
  if (id.type !== 'Identifier') return;
  const imported = init.type === 'CallExpression' ? resolvePromisified(init, bindings)
    : init.type === 'Identifier' ? undefined : resolveImport(init, bindings);
  if (imported) bindings.named.set(id.name, imported);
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

export function walk(node: Node, ancestors: Node[], visit: (node: Node, ancestors: readonly Node[]) => void): void {
  visit(node, ancestors);
  ancestors.push(node);
  for (const child of children(node)) walk(child, ancestors, visit);
  ancestors.pop();
}

export function unwrap(node: Node): Node {
  let current = node;
  while (wrappers.has(current.type)) current = (current as { expression: Expression }).expression;
  return current;
}

export function memberName(node: Node): string | undefined {
  if (node.type !== 'MemberExpression' && node.type !== 'OptionalMemberExpression') return undefined;
  if (!node.computed && node.property.type === 'Identifier') return node.property.name;
  if (node.computed && node.property.type === 'StringLiteral') return node.property.value;
  return undefined;
}

export function propertyKey(node: Node): string | undefined {
  if (node.type !== 'ObjectProperty' && node.type !== 'ClassProperty' && node.type !== 'ObjectMethod'
    && node.type !== 'ClassMethod' && node.type !== 'ClassPrivateProperty' && node.type !== 'ClassPrivateMethod') return undefined;
  const key = node.key;
  if (key.type === 'PrivateName') return key.id.name;
  if (node.type !== 'ClassPrivateProperty' && node.type !== 'ClassPrivateMethod' && node.computed) {
    return key.type === 'StringLiteral' ? key.value : undefined;
  }
  return key.type === 'Identifier' ? key.name : key.type === 'StringLiteral' ? key.value : undefined;
}
