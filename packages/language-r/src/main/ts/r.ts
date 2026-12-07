import { measures } from '@repometry/tree-sitter';
import type { LanguageUnit as Grammar } from '@repometry/tree-sitter';
import manifest from '../resources/grammar.json' with { type: 'json' };
import { rSyntax } from '@repometry/core/internal/model/file-type-syntax.js';

type Node = Parameters<Grammar['name']>[0];

const assignsLeft = new Set(['<-', '<<-', '=']);
const assignsRight = new Set(['->', '->>']);

function name(node: Node): string | undefined {
  let value = node;
  while (value.parent?.type === 'parenthesized_expression') value = value.parent;
  const binding = value.parent;
  if (binding?.type !== 'binary_operator') return undefined;
  const operator = binding.childForFieldName('operator')?.type;
  if (operator === undefined) return undefined;
  const left = assignsLeft.has(operator);
  if (!left && !assignsRight.has(operator)) return undefined;
  if (binding.childForFieldName(left ? 'rhs' : 'lhs')?.id !== value.id) return undefined;
  const target = binding.childForFieldName(left ? 'lhs' : 'rhs');
  return target?.type === 'identifier' ? target.text : undefined;
}

function parameterCount(node: Node): number {
  return node.childForFieldName('parameters')?.childrenForFieldName('parameter').length ?? 0;
}

const explicitReturn = { exit: 'return' } as const;
const loop = { flow: 'nest', decision: true } as const;

const tokens: Grammar['tokens'] = {
  candidates: new Set([
    'arguments', 'binary_operator', 'braced_expression', 'call', 'for_statement', 'function_definition', 'if_statement',
    'repeat_statement', 'subset', 'subset2', 'while_statement',
  ]),
  kinds: new Map([
    ['identifier', 'identifier'], ['integer', 'integer'], ['float', 'float'], ['complex', 'complex'], ['string', 'string'],
    ['true', 'boolean'], ['false', 'boolean'], ['null', 'null'], ['na', 'missing'], ['inf', 'infinity'], ['nan', 'nan'],
  ]),
};

export const r: Grammar = {
  language: { id: 'r', label: 'R', color: '#198ce7', extensions: ['.r', '.R'], measures, syntax: rSyntax },
  tool: { package: manifest.package, version: manifest.version },
  asset: new URL('../resources/tree-sitter.wasm', import.meta.url),
  prepareSource: text => text,
  columns: 'codepoints', name,
  rules: {
    function_definition: { flow: 'function', requiresBody: true, parameters: parameterCount },
    if_statement: { flow: 'if', decision: true },
    for_statement: loop,
    while_statement: loop,
    repeat_statement: loop,
    call: { select: node => {
      const callee = node.childForFieldName('function');
      return callee?.type === 'identifier' && callee.text === 'return' ? explicitReturn : undefined;
    } },
  },
  parens: new Set(['parenthesized_expression']), comments: new Set(['comment']), extras: new Set(),
  logicalTypes: new Set(['binary_operator']), logicalOperators: new Set(['&&', '||']), logicalCognitive: 'sequence',
  moduleDepthLabel: 'Module · Control-flow depth', tokens,
};
