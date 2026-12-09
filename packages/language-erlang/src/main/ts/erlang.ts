import type { LanguageConfig as Grammar } from '@repometry/tree-sitter';
import manifest from '../resources/grammar.json' with { type: 'json' };

const erlangSyntax: NonNullable<Grammar['language']['syntax']> = {
  lineComments: ['%'],
  strings: [{ quote: '"' }, { quote: "'" }],
  keywords: ['after', 'and', 'andalso', 'begin', 'case', 'catch', 'div', 'else', 'end', 'fun', 'if',
    'maybe', 'not', 'of', 'or', 'orelse', 'receive', 'rem', 'try', 'when', 'xor'],
};

type Node = Parameters<NonNullable<Grammar['name']>>[0];

function clause(node: Node): Node {
  return node.childForFieldName('clause') ?? node;
}

function parameters(node: Node): number {
  return clause(node).childForFieldName('args')?.childrenForFieldName('args').length ?? 0;
}

const decision = { flow: 'nest', decision: true } as const;

export const erlang: Grammar = {
  language: { id: 'erlang', label: 'Erlang', color: '#b83998', extensions: ['.erl', '.hrl'], syntax: erlangSyntax },
  tool: { package: manifest.package, version: manifest.version },
  asset: new URL('../resources/tree-sitter.wasm', import.meta.url),
  lineBreaks: /\r\n|[\r\n]/g,
  name: node => clause(node).childForFieldName('name')?.text,
  recoverDeclarations: true,
  rules: {
    fun_decl: { flow: 'function', body: node => clause(node).type === 'function_clause' ? [clause(node)] : [],
      requiresBody: true, parameters },
    function_clause: { decision: node => Number(node.childForFieldName('guard') !== null) },
    anonymous_fun: { flow: 'function', body: node => node.childrenForFieldName('clauses'), requiresBody: true,
      parameters: node => parameters(node.childForFieldName('clauses') ?? node) },
    fun_clause: { decision: node => Number(node.childForFieldName('guard') !== null) },
    case_expr: { flow: 'nest' },
    if_expr: { flow: 'nest' },
    receive_expr: { flow: 'nest' },
    try_expr: { flow: 'nest' },
    cr_clause: decision,
    if_clause: decision,
    catch_clause: decision,
    receive_after: decision,
    cond_match_expr: decision,
  },
  parens: new Set(['paren_expr']),
  logicalTypes: new Set(['binary_op_expr']),
  logicalOperators: new Set(['andalso', 'orelse']),
  tokens: {
    candidates: new Set(['fun_decl', 'anonymous_fun', 'cr_clause', 'if_clause', 'catch_clause', 'case_expr', 'if_expr',
      'receive_expr', 'try_expr', 'block_expr', 'match_expr', 'call', 'list_comprehension']),
    kinds: new Map([['atom', 'identifier'], ['var', 'identifier'], ['string', 'string'], ['char', 'character'],
      ['integer', 'number'], ['float', 'number']]),
  },
};
