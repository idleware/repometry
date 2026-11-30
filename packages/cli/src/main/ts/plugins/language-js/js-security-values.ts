import type { Node } from '@babel/types';
import { memberName, propertyKey, unwrap } from './js-security-bindings.js';

const secretWords = new Set(['token', 'secret', 'password', 'passwd', 'passphrase', 'nonce', 'salt', 'otp']);
const keyQualifiers = new Set(['api', 'private', 'session', 'access', 'auth', 'encryption', 'signing', 'crypto', 'master']);
// A name ending in one of these holds a number about the secret, such as tokenIndex, not the secret itself.
const quantityWords = new Set(['index', 'idx', 'count', 'length', 'size', 'delay', 'timeout', 'ms']);
const functionTypes = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression', 'ObjectMethod',
  'ClassMethod', 'ClassPrivateMethod']);

/**
 * The name a value is stored under, found by climbing from the expression to the nearest declarator, assignment,
 * property or return. A returned value takes the enclosing function's name; any other statement ends the search.
 */
export function sinkName(ancestors: readonly Node[]): string | undefined {
  let returning = false;
  for (let index = ancestors.length - 1; index >= 0; index--) {
    const node = ancestors[index]!;
    if (functionTypes.has(node.type)) {
      const own = functionOwnName(node);
      if (own !== undefined) return own;
      returning = false;
      continue;
    }
    if (returning) continue;
    if (node.type === 'ReturnStatement') {
      returning = true;
      continue;
    }
    const sink = assignedName(node);
    if (sink !== undefined) return sink ?? undefined;
    if (isStatementLike(node)) return undefined;
  }
  return undefined;
}

// A null value is an unnamed sink and ends the search.
function assignedName(node: Node): string | null | undefined {
  switch (node.type) {
    case 'VariableDeclarator':
      return node.id.type === 'Identifier' ? node.id.name : null;
    case 'AssignmentExpression': {
      const left = unwrap(node.left);
      return left.type === 'Identifier' ? left.name : memberName(left) ?? null;
    }
    case 'ObjectProperty': case 'ClassProperty': case 'ClassPrivateProperty':
      return propertyKey(node) ?? null;
    case 'JSXAttribute':
      return node.name.type === 'JSXIdentifier' ? node.name.name : node.name.name.name;
    case 'JSXElement': case 'JSXFragment':
      return null;
  }
  return undefined;
}

function functionOwnName(node: Node): string | undefined {
  if ((node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression') && node.id) return node.id.name;
  return propertyKey(node);
}

function isStatementLike(node: Node): boolean {
  return node.type.endsWith('Statement') || node.type.endsWith('Declaration') || node.type === 'Program'
    || node.type === 'SwitchCase' || node.type === 'CatchClause' || node.type === 'StaticBlock';
}

/** Splits camelCase, PascalCase and snake_case names into words and looks for secret-bearing ones. */
export function isSecretName(name: string): boolean {
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase().split(/[^a-z0-9]+/).filter(word => word.length > 0);
  if (words.length === 0 || quantityWords.has(words.at(-1)!)) return false;
  // Bare `key` is too common for list and cache keys, so it counts only with a qualifier such as apiKey or sessionKey.
  return words.some((word, index) => matches(secretWords, word)
    || ((word === 'key' || word === 'keys') && words.some((other, position) => position !== index && matches(keyQualifiers, other))));
}

function matches(set: ReadonlySet<string>, word: string): boolean {
  return set.has(word) || (word.endsWith('s') && set.has(word.slice(0, -1)));
}

export function isPublicHost(host: string): boolean {
  if (host === '' || host.startsWith('[')) return false;
  if (!/^[a-z0-9.-]+$/.test(host) || !host.includes('.') || host.startsWith('.') || host.endsWith('.')) return false;
  if (host === '0.0.0.0' || /^127\.\d+\.\d+\.\d+$/.test(host) || host.endsWith('.localhost')) return false;
  const under = (domain: string) => host === domain || host.endsWith(`.${domain}`);
  // XML namespaces and JSON Schema $schema ids are identifiers that are never fetched.
  return !under('example.com') && !under('example.org') && !under('example.net') && !under('w3.org') && !under('json-schema.org')
    && !host.startsWith('schemas.');
}
