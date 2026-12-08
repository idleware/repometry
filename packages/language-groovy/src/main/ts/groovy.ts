import { measures } from '@repometry/tree-sitter';
import type { LanguageUnit as Grammar } from '@repometry/tree-sitter';
import { groovyType } from '@repometry/core/internal/model/file-types.js';
import manifest from '../resources/grammar.json' with { type: 'json' };

type Node = Parameters<Grammar['name']>[0];

function name(node: Node): string | undefined {
  const declared = node.childForFieldName('name')?.text;
  if (declared) return declared;
  if (node.type !== 'closure' && node.type !== 'lambda_expression') return;
  const parent = node.parent;
  if (parent?.type === 'variable_declarator' && parent.childForFieldName('value')?.id === node.id) {
    return parent.childForFieldName('name')?.text;
  }
}

const callable = { flow: 'function', requiresBody: true } as const;
const classRule = { flow: 'class' } as const;
const decision = { flow: 'nest', decision: true } as const;

export const groovy: Grammar = {
  language: { ...groovyType, measures: [...measures, 'classes'] },
  tool: { package: manifest.package, version: manifest.version },
  asset: new URL('../resources/tree-sitter.wasm', import.meta.url),
  prepareSource: text => text,
  lineBreaks: /\r\n|[\r\n]/g,
  columns: 'codepoints',
  name,
  recoverDeclarations: true,
  rules: {
    method_declaration: callable,
    constructor_declaration: callable,
    compact_constructor_declaration: callable,
    lambda_expression: callable,
    closure: {
      flow: 'function',
      body: node => node.namedChildren.filter(child => child.type !== 'closure_parameters'),
      parameters: node => node.namedChildren.find(child => child.type === 'closure_parameters')?.namedChildCount ?? 1,
    },
    class_declaration: classRule,
    interface_declaration: classRule,
    trait_declaration: classRule,
    enum_declaration: classRule,
    record_declaration: classRule,
    annotation_type_declaration: classRule,
    if_statement: { flow: 'if', decision: true },
    for_statement: decision,
    for_in_statement: decision,
    while_statement: decision,
    do_while_statement: decision,
    catch_clause: decision,
    ternary_expression: decision,
    elvis_expression: decision,
    switch_expression: { flow: 'nest' },
    switch_case: { flow: 'clause', decision: true },
    return_statement: { exit: 'return' },
  },
  singleParameterTypes: new Set(['identifier']),
  parens: new Set(['parenthesized_expression']),
  comments: new Set(['line_comment', 'block_comment', 'groovydoc_comment', 'script_header']),
  extras: new Set(),
  logicalTypes: new Set(['binary_expression', 'logical_implication_expression']),
  logicalOperators: new Set(['&&', '||', '==>']),
  logicalCognitive: 'sequence',
  moduleDepthLabel: 'Module · Control-flow depth',
  tokens: {
    candidates: new Set(['class_declaration', 'method_declaration', 'constructor_declaration', 'closure', 'lambda_expression',
      'block', 'if_statement', 'for_statement', 'for_in_statement', 'while_statement', 'switch_expression', 'catch_clause',
      'expression_statement', 'return_statement', 'local_variable_declaration']),
    kinds: new Map([['identifier', 'identifier'], ['type_identifier', 'identifier'], ['quoted_identifier', 'identifier'],
      ['string_literal', 'string'], ['number_literal', 'number']]),
  },
};
