import { measures } from '@repometry/tree-sitter';
import type { LanguageUnit as Grammar } from '@repometry/tree-sitter';
import { erlangType } from '@repometry/core/internal/model/file-types.js';
import manifest from '../resources/grammar.json' with { type: 'json' };

type Node = Parameters<Grammar['name']>[0];

function clause(node: Node): Node {
  return node.childForFieldName('clause') ?? node;
}

function parameters(node: Node): number {
  return clause(node).childForFieldName('args')?.childrenForFieldName('args').length ?? 0;
}

const decision = { flow: 'nest', decision: true } as const;

export const erlang: Grammar = {
  language: { ...erlangType, measures },
  tool: { package: manifest.package, version: manifest.version },
  asset: new URL('../resources/tree-sitter.wasm', import.meta.url),
  prepareSource: text => text,
  lineBreaks: /\r\n|[\r\n]/g,
  columns: 'codepoints',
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
  comments: new Set(['comment']),
  extras: new Set(),
  logicalTypes: new Set(['binary_op_expr']),
  logicalOperators: new Set(['andalso', 'orelse']),
  logicalCognitive: 'sequence',
  moduleDepthLabel: 'Module · Control-flow depth',
  tokens: {
    candidates: new Set(['fun_decl', 'anonymous_fun', 'cr_clause', 'if_clause', 'catch_clause', 'case_expr', 'if_expr',
      'receive_expr', 'try_expr', 'block_expr', 'match_expr', 'call', 'list_comprehension']),
    kinds: new Map([['atom', 'identifier'], ['var', 'identifier'], ['string', 'string'], ['char', 'character'],
      ['integer', 'number'], ['float', 'number']]),
  },
};
