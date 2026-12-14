import type { LanguageConfig as Grammar } from '@repometry/tree-sitter';
import manifest from '../resources/grammar.json' with { type: 'json' };

const dartSyntax: NonNullable<Grammar['language']['syntax']> = {
  lineComments: ['//'],
  strings: [{ quote: '"' }, { quote: "'" }],
  keywords: [
    'assert', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default', 'do', 'else', 'enum', 'extends',
    'false', 'final', 'finally', 'for', 'if', 'in', 'is', 'new', 'null', 'rethrow', 'return', 'super', 'switch',
    'this', 'throw', 'true', 'try', 'var', 'void', 'while', 'with',
  ],
};

type Node = Parameters<NonNullable<Grammar['name']>>[0];

function declarationSignature(node: Node): Node | null {
  const signature = node.childForFieldName('signature');
  return signature?.type === 'method_signature' ? signature.firstNamedChild : signature;
}

function name(node: Node): string | undefined {
  const signature = declarationSignature(node) ?? node.childForFieldName('parameters') ?? node;
  const declared = signature.childrenForFieldName('name').filter(child => child.isNamed).at(-1);
  if (declared) return declared.text;
  if (node.type === 'mixin_declaration') return node.namedChildren.find(child => child.type === 'identifier')?.text;
  if (signature.type === 'operator_signature') return signature.namedChildren.find(child => child.type === 'binary_operator')?.text;
  if (signature.type === 'factory_constructor_signature') {
    return signature.namedChildren.filter(child => child.type === 'identifier').at(-1)?.text;
  }
}

function parameterList(node: Node): Node | undefined {
  if (node.type === 'formal_parameter_list') return node;
  const list = node.childForFieldName('parameters');
  if (list?.type === 'formal_parameter_list') return list;
  const signature = declarationSignature(node) ?? list ?? node;
  return signature.namedChildren.find(child => child.type === 'formal_parameter_list');
}

function parameterCount(node: Node): number {
  return parameterList(node)?.namedChildren.reduce((count, child) =>
    count + (child.type === 'optional_formal_parameters'
      ? child.namedChildren.filter(parameter => parameter.type === 'formal_parameter').length
      : Number(child.type === 'formal_parameter')), 0) ?? 0;
}

/** A case counts unless it always matches: an unguarded `_`, `var y` or `final y`; `int y` tests the type. */
function switchCase(node: Node): number {
  const pattern = node.childForFieldName('pattern');
  const guarded = node.childForFieldName('guard') !== null;
  const catchAll = !guarded && (pattern?.type === 'constant_pattern' ? pattern.firstNamedChild?.text === '_'
    : pattern?.type === 'variable_pattern' && pattern.namedChildCount === 2
      && ['inferred_type', 'final_builtin'].includes(pattern.firstNamedChild!.type));
  return Number(!catchAll) + Number(guarded);
}

const executable = { flow: 'function', requiresBody: true, parameters: parameterCount } as const;
const typeScope = { flow: 'class' } as const;
const decision = { flow: 'nest', decision: true } as const;
const conditional = { flow: 'if', decision: true } as const;

function exceptionHandler(node: Node) {
  const parent = node.parent;
  // Handler bodies are direct children of the try. The try body has a field and finally wraps its body.
  return parent?.type === 'try_statement' && parent.childForFieldName('body')?.id !== node.id ? decision : undefined;
}

export const dart: Grammar = {
  language: { id: 'dart', label: 'Dart', color: '#00b4ab', extensions: ['.dart'], syntax: dartSyntax },
  tool: { package: manifest.package, version: manifest.version },
  asset: new URL('../resources/tree-sitter.wasm', import.meta.url),
  name, recoverDeclarations: true,
  rules: {
    function_declaration: executable,
    method_declaration: executable,
    function_expression: executable,
    lambda_expression: executable,
    class_definition: typeScope,
    enum_declaration: typeScope,
    mixin_declaration: { ...typeScope, body: node => node.namedChildren.filter(child => child.type === 'class_body') },
    extension_declaration: typeScope,
    extension_type_declaration: typeScope,
    block: { select: exceptionHandler },
    if_statement: conditional,
    if_element: conditional,
    conditional_expression: decision,
    for_statement: decision,
    while_statement: decision,
    do_statement: decision,
    for_element: decision,
    switch_statement: { flow: 'nest' },
    switch_expression: { flow: 'nest' },
    switch_statement_case: { decision: switchCase },
    switch_expression_case: { decision: switchCase },
    if_null_expression: { decision: true },
    return_statement: { exit: 'return' },
    break_statement: { exit: 'label' },
    continue_statement: { exit: 'label' },
  },
  comments: new Set(['comment', 'documentation_comment']),
  logicalTypes: new Set(['logical_and_expression', 'logical_or_expression']),
  logicalOperators: new Set(['logical_and_operator', 'logical_or_operator']),
  namedLogicalOperators: true,
  tokens: {
    candidates: new Set(['function_declaration', 'method_declaration', 'function_expression', 'lambda_expression',
      'class_definition', 'enum_declaration', 'mixin_declaration', 'extension_declaration', 'extension_type_declaration',
      'block', 'if_statement', 'if_element', 'for_statement', 'for_element', 'while_statement', 'do_statement',
      'conditional_expression', 'switch_statement', 'switch_expression', 'switch_statement_case', 'switch_expression_case',
      'try_statement', 'expression_statement', 'return_statement', 'local_variable_declaration']),
    kinds: new Map([
      ['identifier', 'identifier'], ['type_identifier', 'identifier'], ['string_literal', 'string'],
      ['decimal_integer_literal', 'number'], ['decimal_floating_point_literal', 'number'],
      ['hex_integer_literal', 'number'], ['true', 'boolean'], ['false', 'boolean'], ['null_literal', 'null'],
    ]),
    literalsWithComments: new Set(['string_literal']),
  },
};
