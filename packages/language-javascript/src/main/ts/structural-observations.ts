import { isClass, isFunction } from '@babel/types';
import type { Function as FunctionNode, Node } from '@babel/types';
import type { FunctionComplexity, StructuralCheck, StructuralObservation } from '@repometry/core';
import type { SourceLines } from '@repometry/core/internal/language.js';
import { children } from './function-facts.js';
import type { FunctionNaming } from './qualified-names.js';

const complexityBlocks = new Set<string>([
  'IfStatement', 'ConditionalExpression', 'ForStatement', 'ForInStatement', 'ForOfStatement',
  'WhileStatement', 'DoWhileStatement', 'CatchClause', 'SwitchStatement',
]);

interface Frame {
  cognitive: number;
  returns: number;
  nestedRange?: Node;
  maxNesting: number;
  readonly anchor?: string;
}

export function structuralObservations(ast: Node, names: ReadonlyMap<Node, FunctionNaming>, source: SourceLines) {
  const observations: StructuralObservation[] = [];
  const cognitiveFunctions: FunctionComplexity[] = [];
  let cognitive = 0;
  let classes = 0;
  const topLevel: Frame = { cognitive: 0, returns: 0, maxNesting: 0 };
  visit(ast, topLevel, 0);
  if (topLevel.nestedRange !== undefined) observe('nested-control-flow', topLevel.maxNesting, 'Module control-flow depth', topLevel.nestedRange);
  cognitive += topLevel.cognitive;
  observe('file-complexity', cognitive, 'File cognitive complexity');
  return { observations, cognitiveFunctions, cognitiveComplexity: cognitive, classes };

  function visit(node: Node, frame: Frame, depth: number, parent?: Node): void {
    if (isClass(node)) classes++;
    if (isFunction(node) && node.body) return visitFunction(node);
    score(node, frame, parent);
    const block = complexityBlocks.has(node.type);
    if (block) enterBlock(node, frame, depth, parent);
    for (const child of children(node)) {
      if (node.type === 'IfStatement' && child === node.alternate) visitAlternate(child, frame, depth, node);
      else visit(child, frame, depth + Number(block), node);
    }
  }

  function visitFunction(node: FunctionNode): void {
    const naming = names.get(node);
    const own: Frame = { cognitive: 0, returns: 0, maxNesting: 0, anchor: naming?.anchor };
    visit(node.body, own, 0, node);
    for (const parameter of node.params) visit(parameter, own, 0, node);
    const name = naming?.name;
    const { start } = node;
    cognitiveFunctions.push({ line: start == null ? undefined : source.line(start),
      column: start == null ? undefined : source.column(start, 'utf16'), name, value: own.cognitive });
    const label = name ?? '(anonymous)';
    cognitive += own.cognitive;
    observe('function-parameters', node.params.length, `${label} · Parameters`, node, own.anchor);
    observe('return-statements', own.returns, `${label} · Return statements`, node, own.anchor);
    observe('function-complexity', own.cognitive, `${label} · Cognitive complexity`, node, own.anchor);
    if (own.nestedRange !== undefined) {
      observe('nested-control-flow', own.maxNesting, `${label} · Control-flow depth`, own.nestedRange, own.anchor);
    }
  }

  function score(node: Node, frame: Frame, parent: Node | undefined): void {
    switch (node.type) {
      case 'ReturnStatement':
        frame.returns++;
        return;
      case 'BreakStatement': case 'ContinueStatement':
        if (node.label) frame.cognitive++;
        return;
      case 'LogicalExpression': {
        if (parent?.type === 'LogicalExpression') return;
        const { cognitive, operators } = logicalFacts(node);
        frame.cognitive += cognitive;
        if (operators > 0) observe('boolean-logic', operators, 'Logical operators in one expression', node, frame.anchor);
      }
    }
  }

  /** An `else if` adds one; any other block adds one plus its depth, and may become the deepest nesting. */
  function enterBlock(node: Node, frame: Frame, depth: number, parent: Node | undefined): void {
    const chained = node.type === 'IfStatement' && parent?.type === 'IfStatement' && parent.alternate === node;
    frame.cognitive += chained ? 1 : 1 + depth;
    if (depth + 1 > frame.maxNesting) {
      frame.maxNesting = depth + 1;
      frame.nestedRange = node;
    }
  }

  function visitAlternate(alternate: Node, frame: Frame, depth: number, node: Node): void {
    if (alternate.type === 'IfStatement') return visit(alternate, frame, depth, node);
    frame.cognitive++;
    visit(alternate, frame, depth + 1, node);
  }

  function observe(check: StructuralCheck, value: number, label: string, location?: Node, anchor?: string): void {
    observations.push({ check, value, label, line: location?.start == null ? undefined : source.line(location.start),
      endLine: location?.end == null ? undefined : source.line(location.end),
      ...(anchor === undefined ? {} : { anchor }) });
  }
}

function logicalFacts(root: Node) {
  const boolean: ('&&' | '||')[] = [];
  let cognitive = 0;
  let hasCoalescing = false;
  visit(root);
  // Retain parent-based scoring of existing boolean-only expressions. In a mixed expression, compare
  // adjacent boolean operators in source order after skipping every coalescing operator.
  if (hasCoalescing) cognitive = boolean.filter((operator, index) => operator !== boolean[index - 1]).length;
  return { cognitive, operators: boolean.length };

  function visit(node: Node, parent?: string): void {
    if (node.type !== 'LogicalExpression') return;
    const { operator } = node;
    visit(node.left, operator);
    if (operator === '??') hasCoalescing = true;
    else {
      boolean.push(operator);
      cognitive += Number(operator !== parent);
    }
    visit(node.right, operator);
  }
}
