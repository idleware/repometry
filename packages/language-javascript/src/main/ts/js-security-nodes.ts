import type { Expression, Node } from '@babel/types';
import { children } from './function-facts.js';

const wrappers = new Set(['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression', 'TSTypeAssertion',
  'ParenthesizedExpression', 'TypeCastExpression']);
const keyedTypes = new Set(['ObjectProperty', 'ClassProperty', 'ObjectMethod', 'ClassMethod', 'ClassPrivateProperty', 'ClassPrivateMethod']);
const globalObjects = new Set(['globalThis', 'window', 'self', 'global']);

/** A value fixed at write time: literals, expression-free templates and concatenations of those. */
export function isStatic(node: Node): boolean {
  const value = unwrap(node);
  switch (value.type) {
    case 'StringLiteral': case 'NumericLiteral': case 'BooleanLiteral': case 'NullLiteral': case 'BigIntLiteral': case 'RegExpLiteral':
      return true;
    case 'TemplateLiteral':
      return value.expressions.every(isStatic);
    case 'BinaryExpression':
      return value.operator === '+' && value.left.type !== 'PrivateName' && isStatic(value.left) && isStatic(value.right);
    default:
      return false;
  }
}

export function isDynamic(node: Node | undefined): boolean {
  return node !== undefined && !isStatic(node);
}

export function isDynamicMarkup(node: Node): boolean {
  return !isStatic(node) && !isSanitized(node);
}

/** A template with interpolations or a `+` concatenation whose parts are not all literal. */
export function isBuiltString(node: Node): boolean {
  const value = unwrap(node);
  return (value.type === 'TemplateLiteral' || (value.type === 'BinaryExpression' && value.operator === '+')) && !isStatic(value);
}

export function staticString(node: Node): string | undefined {
  const value = unwrap(node);
  if (value.type === 'StringLiteral') return value.value;
  if (value.type === 'TemplateLiteral' && value.expressions.length === 0) return value.quasis[0]?.value.cooked ?? undefined;
  return undefined;
}

export function isFalse(node: Node): boolean {
  const value = unwrap(node);
  return value.type === 'BooleanLiteral' && !value.value;
}

export function isZero(node: Node): boolean {
  const value = unwrap(node);
  return (value.type === 'StringLiteral' && value.value === '0') || (value.type === 'NumericLiteral' && value.value === 0);
}

/** Markup passed through a function named like a sanitizer or escaper, such as DOMPurify.sanitize(html). */
function isSanitized(node: Node): boolean {
  const value = unwrap(node);
  if (value.type !== 'CallExpression' && value.type !== 'OptionalCallExpression') return false;
  const callee = unwrap(value.callee);
  const name = callee.type === 'Identifier' ? callee.name : memberName(callee);
  return name !== undefined && /sanitize|escape/i.test(name);
}

/** The unwrapped object of a member access to `name`, such as `Math` in `Math.random`. */
function memberObject(node: Node, name: string): Node | undefined {
  if (memberName(node) !== name || (node.type !== 'MemberExpression' && node.type !== 'OptionalMemberExpression')) return undefined;
  return unwrap(node.object);
}

function isIdentifier(node: Node | undefined, name: string): boolean {
  return node?.type === 'Identifier' && node.name === name;
}

/** `eval`, `Function` or the same name read from globalThis, window, self or global. */
export function isGlobal(node: Node, name: string): boolean {
  if (node.type === 'Identifier') return node.name === name;
  const object = memberObject(node, name);
  return object?.type === 'Identifier' && globalObjects.has(object.name);
}

export function isMathRandom(node: Node): boolean {
  return isIdentifier(memberObject(node, 'random'), 'Math');
}

export function isDocumentWrite(node: Node): boolean {
  const object = memberObject(node, 'write') ?? memberObject(node, 'writeln');
  return object !== undefined && isGlobal(object, 'document');
}

export function isProcessEnv(node: Node): boolean {
  if (node.type !== 'MemberExpression' && node.type !== 'OptionalMemberExpression') return false;
  return isIdentifier(memberObject(unwrap(node.object), 'env'), 'process');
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

type Keyed = Extract<Node, { type: 'ObjectProperty' | 'ClassProperty' | 'ObjectMethod' | 'ClassMethod' | 'ClassPrivateProperty'
  | 'ClassPrivateMethod' }>;

function isKeyed(node: Node): node is Keyed {
  return keyedTypes.has(node.type);
}

export function propertyKey(node: Node): string | undefined {
  if (!isKeyed(node)) return undefined;
  const key = node.key;
  if (key.type === 'PrivateName') return key.id.name;
  if (node.type !== 'ClassPrivateProperty' && node.type !== 'ClassPrivateMethod' && node.computed) {
    return key.type === 'StringLiteral' ? key.value : undefined;
  }
  return key.type === 'Identifier' ? key.name : key.type === 'StringLiteral' ? key.value : undefined;
}
