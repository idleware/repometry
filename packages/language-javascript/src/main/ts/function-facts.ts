import { VISITOR_KEYS, isBlockStatement, isFunction } from '@babel/types';
import type { Function as BabelFunction, Node } from '@babel/types';
import type { FunctionComplexity } from '@repometry/core';
import type { SourceLines } from '@repometry/core/internal/model/source-lines.js';
import type { FunctionNaming } from './qualified-names.js';

const decisionNodes = new Set(['IfStatement', 'ConditionalExpression', 'ForStatement', 'ForInStatement', 'ForOfStatement',
  'WhileStatement', 'DoWhileStatement', 'CatchClause', 'LogicalExpression']);

export function functionFacts(ast: Node, names: ReadonlyMap<Node, FunctionNaming>, source: SourceLines) {
  let functions = 0;
  const bodyRanges: [number, number][] = [];
  // Naming already visits all functions, including those outside the decision scopes below.
  for (const node of names.keys()) {
    if (!isFunction(node) || !node.body) continue;
    functions++;
    const range = bodyRange(node.body, source);
    if (range) bodyRanges.push(range);
  }
  const cyclomaticFunctions: FunctionComplexity[] = [];
  visit(ast, undefined);
  return { functions, cyclomaticFunctions, functionBodies: mergeBodyRanges(bodyRanges) };

  function visit(node: Node, frame: { value: number } | undefined): void {
    if (isFunction(node) && node.body) {
      const own = { value: 1 };
      // The body defines this method's decision scope. Nested functions get separate frames.
      visit(node.body, own);
      for (const parameter of node.params) visit(parameter, undefined);
      const { start } = node;
      cyclomaticFunctions.push({ line: start == null ? undefined : source.line(start),
        column: start == null ? undefined : source.column(start, 'utf16'), name: names.get(node)?.name, value: own.value });
      return;
    }
    if (frame && (decisionNodes.has(node.type) || (node.type === 'SwitchCase' && node.test !== null))) frame.value++;
    for (const child of children(node)) visit(child, frame);
  }
}

function bodyRange(body: NonNullable<BabelFunction['body']>, source: SourceLines): [number, number] | undefined {
  const first = isBlockStatement(body) ? body.directives[0] ?? body.body[0] : body;
  const last = isBlockStatement(body) ? body.body.at(-1) ?? body.directives.at(-1) : body;
  if (first?.start != null && last?.end != null) return [source.line(first.start), source.line(last.end)];
}

function mergeBodyRanges(ranges: [number, number][]): [number, number][] {
  const merged: [number, number][] = [];
  for (const [first, last] of ranges.sort(([left], [right]) => left - right)) {
    const previous = merged.at(-1);
    if (previous && first <= previous[1] + 1) previous[1] = Math.max(previous[1], last);
    else merged.push([first, last]);
  }
  return merged;
}

const noChildren: readonly Node[] = [];

export function children(node: Node): readonly Node[] {
  const keys = VISITOR_KEYS[node.type];
  if (!keys?.length) return noChildren;
  const properties = node as unknown as Record<string, Node | readonly Node[] | null | undefined>;
  const result: Node[] = [];
  for (const key of keys) {
    const value = properties[key];
    if (Array.isArray(value)) {
      for (const child of value) if (child) result.push(child);
    } else if (value && 'type' in value) {
      result.push(value);
    }
  }
  return result;
}
