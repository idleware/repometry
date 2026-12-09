import type { LanguageConfig as Grammar } from '@repometry/tree-sitter';
import manifest from '../resources/grammar.json' with { type: 'json' };

const soliditySyntax: NonNullable<Grammar['language']['syntax']> = {
  lineComments: ['//'], blockComments: [['/*', '*/']], strings: [{ quote: '"' }, { quote: "'" }],
  keywords: ['abstract', 'assembly', 'break', 'catch', 'constructor', 'continue', 'contract', 'delete', 'do', 'else',
    'emit', 'enum', 'error', 'event', 'external', 'fallback', 'false', 'for', 'function', 'if', 'immutable', 'import',
    'interface', 'library', 'mapping', 'modifier', 'new', 'override', 'payable', 'pragma', 'private', 'public', 'pure',
    'receive', 'return', 'returns', 'revert', 'struct', 'true', 'try', 'type', 'unchecked', 'using', 'view', 'virtual', 'while'],
};

type Node = Parameters<NonNullable<Grammar['name']>>[0];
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
  language: { id: 'solidity', label: 'Solidity', color: '#aa6746', extensions: ['.sol'], syntax: soliditySyntax },
  tool: { package: manifest.package, version: manifest.version },
  asset: new URL('../resources/tree-sitter.wasm', import.meta.url),
  name, recoverDeclarations: true,
  rules: {
    ...Object.fromEntries(functions.map(type => [type, callable])),
    ...Object.fromEntries(types.map(type => [type, { flow: 'class', requiresBody: true }])),
    if_statement: { flow: 'if', decision: true, alternative: alternate },
    statement: { chainedAlternative: true },
    while_statement: decision, do_while_statement: decision, for_statement: decision,
    catch_clause: decision, ternary_expression: decision, return_statement: { exit: 'return' },
  },
  parens: new Set(['parenthesized_expression', 'expression']),
  logicalTypes: new Set(['binary_expression']), logicalOperators: new Set(['&&', '||']),
  tokens: {
    candidates: new Set([...functions, ...types, 'assembly_statement', 'block_statement', 'expression_statement',
      'for_statement', 'function_body', 'if_statement', 'return_statement', 'try_statement', 'while_statement']),
    kinds: new Map([['identifier', 'identifier'], ['number_literal', 'number'], ['string_literal', 'string'],
      ['hex_string_literal', 'string'], ['unicode_string_literal', 'string'], ['boolean_literal', 'boolean']]),
  },
};
