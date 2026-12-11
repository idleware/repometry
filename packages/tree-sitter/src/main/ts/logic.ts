import type { Node } from 'web-tree-sitter';
import type { Grammar } from './language.js';

export function logicalOperator(node: Node, grammar: Grammar, type = node.type): string | undefined {
  if (!grammar.logicalTypes.has(type)) return undefined;
  const operator = node.childForFieldName('operator') ?? node.children.find(child => grammar.logicalOperatorToken
    ? child.type === grammar.logicalOperatorToken
    : grammar.namedLogicalOperators ? grammar.logicalOperators.has(child.type) : !child.isNamed);
  if (!operator) return undefined;
  const spelling = grammar.logicalOperatorSpelling ? operator.text : operator.type;
  return grammar.logicalOperators.has(spelling) ? spelling : undefined;
}

export function expressionOperators(root: Node, grammar: Grammar): string[] {
  const sequence: string[] = [];
  const pending: (Node | string)[] = [root];
  while (pending.length) {
    const node = pending.pop()!;
    if (typeof node === 'string') sequence.push(node);
    else for (const item of operatorWork(node, grammar)) pending.push(item);
  }
  return sequence;
}

function operatorWork(node: Node, grammar: Grammar): (Node | string)[] {
  const type = node.type;
  if (grammar.parens.has(type)) return node.namedChildren.reverse();
  const operator = logicalOperator(node, grammar, type);
  if (operator === undefined) return [];
  const left = node.childForFieldName('left');
  const right = node.childForFieldName('right');
  if (left && right) return [right, operator, left];
  const children = node.namedChildren.filter(child => {
    const childType = child.type;
    return !grammar.comments.has(childType) && !grammar.extras.has(childType)
      && childType !== grammar.logicalOperatorToken
      && !(grammar.namedLogicalOperators && grammar.logicalOperators.has(childType));
  });
  const first = left ?? children[0];
  const second = right ?? children[1];
  return [...(second ? [second] : []), operator, ...(first ? [first] : [])];
}
