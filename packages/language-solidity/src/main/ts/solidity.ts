import { measures } from '@repometry/tree-sitter';
import type { LanguageUnit as Grammar } from '@repometry/tree-sitter';
import { solidityType } from '@repometry/core/internal/model/file-types.js';
import manifest from '../resources/grammar.json' with { type: 'json' };

type Node = Parameters<Grammar['name']>[0];
const functions = ['function_definition', 'modifier_definition', 'constructor_definition', 'fallback_receive_definition'];
const types = ['contract_declaration', 'interface_declaration', 'library_declaration', 'struct_declaration', 'enum_declaration'];
const decision = { flow: 'nest', decision: true } as const;
const callable = { flow: 'function', requiresBody: true,
  parameters: (node: Node) => node.namedChildren.filter(child => child.type === 'parameter').length } as const;

function name(node: Node): string | undefined {
  if (node.type === 'constructor_definition') return 'constructor';
  if (node.type === 'fallback_receive_definition') return node.firstChild?.type === 'receive' ? 'receive' : 'fallback';
  return node.childForFieldName('name')?.text;
}

function alternate(node: Node): Node | null {
  const position = node.children.findIndex(child => child.type === 'else');
  return position < 0 ? null : node.children.slice(position + 1).find(child => child.type === 'statement') ?? null;
}

export const solidity: Grammar = {
  language: { ...solidityType, measures: [...measures, 'classes'] },
  tool: { package: manifest.package, version: manifest.version },
  asset: new URL('../resources/tree-sitter.wasm', import.meta.url),
  prepareSource: text => text,
  columns: 'codepoints', name, recoverDeclarations: true,
  rules: {
    ...Object.fromEntries(functions.map(type => [type, callable])),
    ...Object.fromEntries(types.map(type => [type, { flow: 'class', requiresBody: true }])),
    if_statement: { flow: 'if', decision: true, alternative: alternate },
    statement: { chainedAlternative: true },
    while_statement: decision, do_while_statement: decision, for_statement: decision,
    catch_clause: decision, ternary_expression: decision, return_statement: { exit: 'return' },
  },
  parens: new Set(['parenthesized_expression', 'expression']), comments: new Set(['comment']), extras: new Set(),
  logicalTypes: new Set(['binary_expression']), logicalOperators: new Set(['&&', '||']), logicalCognitive: 'sequence',
  moduleDepthLabel: 'Module · Control-flow depth',
  tokens: {
    candidates: new Set([...functions, ...types, 'assembly_statement', 'block_statement', 'expression_statement',
      'for_statement', 'function_body', 'if_statement', 'return_statement', 'try_statement', 'while_statement']),
    kinds: new Map([['identifier', 'identifier'], ['number_literal', 'number'], ['string_literal', 'string'],
      ['hex_string_literal', 'string'], ['unicode_string_literal', 'string'], ['boolean_literal', 'boolean']]),
  },
};
