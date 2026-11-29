import type { LicenseKind } from './license-evidence.js';
import { canonicalLicense, catalog, exceptions } from './spdx-catalog.js';
import { maxLicenseLength } from './license-evidence.js';

export type Decision = 'allowed' | 'denied' | 'unknown' | 'unclassified';
const operators = new Set(['AND', 'OR', 'WITH', '(', ')']);
const expressionToken = /\s+|[()]|(?:[A-Za-z0-9.-]+:)?[A-Za-z0-9.-]+\+?/y;

export function evaluateLicenseExpression(expression: string | undefined, evaluate: (id: string) => Decision): Decision {
  if (expression === undefined || expression.length > maxLicenseLength) return 'unknown';
  const parsed = tokenize(expression);
  if (parsed === undefined) return 'unknown';
  const tokens = parsed;
  let cursor = 0;
  function operand(depth: number): Decision | undefined {
    if (depth > 64) return undefined;
    const token = tokens[cursor++];
    if (token === '(') {
      const result = composite(depth + 1, 'OR');
      return tokens[cursor++] === ')' ? result : undefined;
    }
    if (token === undefined || operators.has(token)) return undefined;
    if (tokens[cursor] === 'WITH') {
      cursor++;
      const exception = tokens[cursor++];
      if (!exception || !exceptions.has(exception.toLowerCase())) return undefined;
    }
    const id = canonicalLicense(token);
    return id === undefined ? undefined : evaluate(id);
  }
  function composite(depth: number, operator: 'AND' | 'OR'): Decision | undefined {
    const next = () => operator === 'AND' ? operand(depth) : composite(depth, 'AND');
    let result = next();
    while (result !== undefined && tokens[cursor] === operator) {
      cursor++;
      const right = next();
      if (right === undefined) return undefined;
      result = combine(result, right, operator);
    }
    return result;
  }
  const decision = composite(0, 'OR');
  return cursor === tokens.length ? decision ?? 'unknown' : 'unknown';
}

function tokenize(text: string): string[] | undefined {
  const tokens: string[] = [];
  for (let index = 0; index < text.length; index = expressionToken.lastIndex) {
    expressionToken.lastIndex = index;
    const token = expressionToken.exec(text)?.[0];
    if (!token) return undefined;
    if (token === 'WITH' && (!/\s/.test(text[index - 1] ?? '') || !/\s/.test(text[expressionToken.lastIndex] ?? ''))) return undefined;
    if (token.trim()) tokens.push(token);
  }
  return tokens;
}

function combine(left: Decision, right: Decision, operator: 'AND' | 'OR'): Decision {
  const decisive = operator === 'AND' ? 'denied' : 'allowed';
  if (left === decisive || right === decisive) return decisive;
  if (left === right) return left;
  return left === 'unknown' || right === 'unknown' ? 'unknown' : 'unclassified';
}

export function licenseKind(expression: string | undefined): LicenseKind {
  const approved = evaluateLicenseExpression(expression, id => catalog.get(id.toLowerCase())?.osiApproved ? 'allowed' : 'unknown');
  if (approved === 'allowed') return 'osi';
  const recognized = evaluateLicenseExpression(expression, id =>
    id === 'UNLICENSED' || catalog.has(id.toLowerCase()) ? 'allowed' : 'unknown');
  return recognized === 'allowed' ? 'other' : 'unknown';
}
