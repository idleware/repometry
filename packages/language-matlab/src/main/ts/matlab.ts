import type { LanguageConfig as Grammar } from '@repometry/tree-sitter';
import manifest from '../resources/grammar.json' with { type: 'json' };

const matlabSyntax: NonNullable<Grammar['language']['syntax']> = {
  lineComments: ['%'], blockComments: [['%{', '%}']],
  strings: [{ quote: "'", raw: true, doubleEnd: true }, { quote: '"', raw: true, doubleEnd: true }],
  keywords: ['arguments', 'break', 'case', 'catch', 'classdef', 'continue', 'else', 'elseif', 'end', 'enumeration',
    'events', 'for', 'function', 'if', 'methods', 'otherwise', 'parfor', 'persistent', 'properties', 'return', 'spmd',
    'switch', 'try', 'while'],
};

type Node = Parameters<NonNullable<Grammar['name']>>[0];
const decision = { flow: 'nest', decision: true } as const;
const alternative = (node: Node) => node.type === 'elseif_clause' || node.type === 'else_clause' ? [node] : undefined;

function name(node: Node): string | undefined {
  if (node.type !== 'lambda') return node.childForFieldName('name')?.text;
  const assignment = node.parent;
  const target = assignment?.type === 'assignment' ? assignment.childForFieldName('left') : null;
  return target?.type === 'identifier' ? target.text : undefined;
}

function parameters(node: Node): number {
  const argumentsNode = node.namedChildren.find(member => member.type === 'function_arguments' || member.type === 'arguments');
  return argumentsNode?.namedChildCount ?? 0;
}

function functionRegions(node: Node) {
  if (node.lastChild?.type === 'end') return;
  const body = node.namedChildren.find(child => child.type === 'block');
  if (!body) return;
  for (let statement = body.lastNamedChild; statement; statement = statement.previousNamedSibling) {
    if (!statement.isExtra) {
      return [{ body, name: name(node), parameters: parameters(node), start: node.startIndex, end: statement.endIndex }];
    }
  }
}

export const matlab: Grammar = {
  language: { id: 'matlab', label: 'MATLAB', color: '#e16737', syntax: matlabSyntax, extensions: ['.m'] },
  tool: { package: manifest.package, version: manifest.version },
  asset: new URL('../resources/tree-sitter.wasm', import.meta.url),
  name, recoverDeclarations: true,
  rules: {
    function_definition: { flow: 'function', parameters, functionRegions, body: node => node.namedChildren.filter(child => child.type === 'block') },
    lambda: { flow: 'function', parameters, body: node => node.childrenForFieldName('expression') },
    class_definition: { flow: 'class', body: node => node.namedChildren },
    if_statement: { flow: 'if', decision: true, alternativeBranches: alternative },
    elseif_clause: { flow: 'elif', decision: true }, else_clause: { flow: 'else' },
    for_statement: decision, while_statement: decision, catch_clause: decision,
    switch_statement: { flow: 'nest' }, case_clause: { decision: true }, return_statement: { exit: 'return' },
  },
  parens: new Set(['parenthesis']),
  logicalTypes: new Set(['boolean_operator']), logicalOperators: new Set(['&&', '||']),
  tokens: {
    candidates: new Set(['assignment', 'block', 'case_clause', 'class_definition', 'for_statement', 'function_definition',
      'if_statement', 'lambda', 'switch_statement', 'try_statement', 'while_statement']),
    kinds: new Map([['identifier', 'identifier'], ['number', 'number'], ['string', 'string']]),
  },
};
