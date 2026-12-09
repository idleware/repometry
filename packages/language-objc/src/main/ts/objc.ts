import type { LanguageConfig as Grammar } from '@repometry/tree-sitter';
import manifest from '../resources/grammar.json' with { type: 'json' };

const cFamily = {
  lineComments: ['//'],
  strings: [{ quote: '"' }, { quote: "'" }],
  stringPrefixes: ['L', 'u', 'U', 'u8'],
} satisfies NonNullable<Grammar['language']['syntax']>;

// WG14 N3096 §6.4.1, including the alternative spellings. Line splices can hide block markers.
const cSyntax: NonNullable<Grammar['language']['syntax']> = {
  ...cFamily,
  keywords: [
    'alignas', 'alignof', 'auto', 'bool', 'break', 'case', 'char', 'const', 'constexpr', 'continue', 'default',
    'do', 'double', 'else', 'enum', 'extern', 'false', 'float', 'for', 'goto', 'if', 'inline', 'int', 'long',
    'nullptr', 'register', 'restrict', 'return', 'short', 'signed', 'sizeof', 'static', 'static_assert', 'struct',
    'switch', 'thread_local', 'true', 'typedef', 'typeof', 'typeof_unqual', 'union', 'unsigned', 'void',
    'volatile', 'while', '_Alignas', '_Alignof', '_Atomic', '_BitInt', '_Bool', '_Complex', '_Decimal128',
    '_Decimal32', '_Decimal64', '_Generic', '_Imaginary', '_Noreturn', '_Static_assert', '_Thread_local',
  ],
};

const objcSyntax: NonNullable<Grammar['language']['syntax']> = {
  ...cSyntax,
  keywords: [...cSyntax.keywords ?? [], 'BOOL', 'Class', 'IMP', 'NO', 'SEL', 'YES', 'id', 'instancetype',
    'nil', 'self', 'super'],
};

type Node = Parameters<NonNullable<Grammar['name']>>[0];

function innerDeclarator(node: Node): Node | null {
  const part = node.childForFieldName('declarator');
  if (part || node.type !== 'parenthesized_declarator') return part;
  return node.namedChildren.find(child => child.type === 'identifier' || child.type.endsWith('_declarator')) ?? null;
}

function declaratorParts(node: Node): Node[] {
  const parts: Node[] = [];
  for (let part = innerDeclarator(node); part; part = innerDeclarator(part)) parts.push(part);
  return parts;
}

function name(node: Node): string | undefined {
  if (node.type === 'class_implementation') {
    const base = node.namedChildren.find(child => child.type === 'identifier')?.text;
    const category = node.childForFieldName('category')?.text;
    return base && category ? base + '(' + category + ')' : base;
  }
  if (node.type === 'function_definition') return declaratorParts(node).at(-1)?.text;
  if (node.type === 'method_definition') {
    const signature = node.namedChildren.filter(child => child.type === 'identifier' ||
      (child.type === 'method_parameter' && child.firstChild?.type === ':'));
    return signature.map(child => child.type === 'method_parameter' ? ':' : child.text).join('') || undefined;
  }
}

function parameters(node: Node): number {
  if (node.type === 'method_definition') return node.namedChildren.filter(child => child.type === 'method_parameter').length;
  const list = declaratorParts(node).findLast(part => part.type === 'function_declarator')?.childForFieldName('parameters')
    ?? node.namedChildren.find(child => child.type === 'parameter_list');
  const entries = list?.namedChildren.filter(child => child.type === 'parameter_declaration' ||
    child.type === 'variadic_parameter' || child.type === 'identifier') ?? [];
  const [first, second] = entries;
  const voidArgument = !second && first?.childForFieldName('type')?.text === 'void'
    && !first.childForFieldName('declarator');
  return voidArgument ? 0 : entries.length;
}

const functionRule = { flow: 'function', requiresBody: true, parameters } as const;
const objcBody = (node: Node) => node.namedChildren.filter(child => child.type === 'compound_statement');
const decision = { flow: 'nest', decision: true } as const;

export const objc: Grammar = {
  language: { id: 'objc', label: 'Objective-C', color: '#438eff', extensions: ['.m'], syntax: objcSyntax },
  tool: { package: manifest.package, version: manifest.version },
  asset: new URL('../resources/tree-sitter.wasm', import.meta.url),
  lineBreaks: /\r\n|[\r\n]/g,
  name,
  recoverDeclarations: true,
  rules: {
    function_definition: functionRule,
    method_definition: { ...functionRule, body: objcBody },
    block_literal: { ...functionRule, body: objcBody },
    class_implementation: { flow: 'class', body: node =>
      node.namedChildren.filter(child => child.type === 'implementation_definition') },
    if_statement: { flow: 'if', decision: true },
    else_clause: { flow: 'else', chainedAlternative: true },
    conditional_expression: decision,
    for_statement: decision,
    while_statement: decision,
    do_statement: decision,
    catch_clause: decision,
    switch_statement: { flow: 'nest' },
    case_statement: { decision: node => Number(node.childForFieldName('value') !== null) },
    return_statement: { exit: 'return' },
    goto_statement: { exit: 'label' },
  },
  ignoredFields: { preproc_if: 'condition', preproc_elif: 'condition' },
  logicalTypes: new Set(['binary_expression']),
  logicalOperators: new Set(['&&', '||']),
  tokens: {
    candidates: new Set(['function_definition', 'method_definition', 'block_literal', 'class_implementation',
      'class_interface', 'compound_statement', 'if_statement', 'for_statement', 'while_statement', 'do_statement',
      'switch_statement', 'case_statement', 'try_statement', 'catch_clause', 'return_statement', 'declaration',
      'expression_statement']),
    kinds: new Map([['identifier', 'identifier'], ['field_identifier', 'identifier'], ['type_identifier', 'identifier'],
      ['string_literal', 'string'], ['char_literal', 'character'], ['number_literal', 'number']]),
  },
};
