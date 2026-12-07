import { measures } from '@repometry/tree-sitter';
import type { LanguageUnit } from '@repometry/tree-sitter';
import provenance from '../resources/grammar.json' with { type: 'json' };
import { ocamlSyntax } from '@repometry/core/internal/model/file-type-syntax.js';

type SyntaxNode = Parameters<LanguageUnit['name']>[0];
type Rule = LanguageUnit['rules'][string];

const isType = (node: SyntaxNode | null, ...types: string[]) => node !== null && types.includes(node.type);
const bodyOf = (node: SyntaxNode) => node.childForFieldName('body');
const childrenOf = (node: SyntaxNode, type: string) => node.namedChildren.filter(child => child.type === type);
const explicitParameters = (node: SyntaxNode) => childrenOf(node, 'parameter').length;

function unwrap(node: SyntaxNode | null): SyntaxNode | null {
  while (node?.type === 'parenthesized_expression') node = node.childForFieldName('expression');
  return node;
}

function boundLambda(node: SyntaxNode): SyntaxNode | null {
  if (explicitParameters(node)) return null;
  const body = unwrap(bodyOf(node));
  return isType(body, 'fun_expression', 'function_expression') ? body : null;
}

function belongsToBinding(node: SyntaxNode): boolean {
  let parent = node.parent;
  while (parent?.type === 'parenthesized_expression') parent = parent.parent;
  return parent?.type === 'let_binding' && boundLambda(parent)?.id === node.id;
}

function parameterCount(node: SyntaxNode): number {
  const literal = node.type === 'let_binding' ? boundLambda(node) : null;
  return (literal ?? node).type === 'function_expression' ? 1 : explicitParameters(literal ?? node);
}

function bindingName(pattern: SyntaxNode | null): string | undefined {
  if (!pattern) return undefined;
  switch (pattern.type) {
    case 'value_name': return pattern.text;
    case 'parenthesized_operator': return pattern.namedChildren[0]?.text;
    case 'parenthesized_pattern': return bindingName(pattern.namedChildren[0] ?? null);
    case 'typed_pattern': return bindingName(pattern.childForFieldName('pattern'));
  }
}

function name(node: SyntaxNode): string | undefined {
  return bindingName(node.childForFieldName('pattern')) ?? node.namedChildren.find(child =>
    ['module_name', 'module_type_name', 'class_name', 'class_type_name', 'method_name'].includes(child.type))?.text;
}

const namedFunction: Rule = { flow: 'function', requiresBody: true, parameters: parameterCount };
const scope: Rule = { flow: 'class' };
const nested: Rule = { flow: 'nest' };

function moduleScope(node: SyntaxNode): Rule | undefined {
  const body = bodyOf(node) ?? node.childForFieldName('module_type');
  if (body && isType(body, 'structure', 'functor', 'signature', 'functor_type')) {
    return { ...scope, body: () => [body] };
  }
}

function classScope(node: SyntaxNode): Rule | undefined {
  const body = bodyOf(node) ?? node.childForFieldName('class_type');
  if (body && !isType(body, 'class_path', 'class_type_path')) return { ...scope, body: () => [body] };
}

function refutableArm(node: SyntaxNode): number {
  if (node.parent?.type === 'try_expression') return 1;
  const pattern = node.childForFieldName('pattern');
  return pattern && pattern.text !== '_' && !isType(pattern, 'value_pattern') ? 1 : 0;
}

const rules: LanguageUnit['rules'] = {
  let_binding: { select: node => explicitParameters(node) || boundLambda(node) ? namedFunction : undefined },
  method_definition: namedFunction,
  fun_expression: { select: node => belongsToBinding(node) ? undefined : namedFunction },
  function_expression: {
    select: node => belongsToBinding(node) ? nested
      : { flow: 'function', body: scope => childrenOf(scope, 'match_case'), parameters: parameterCount },
  },
  module_binding: { select: moduleScope },
  module_type_definition: { select: moduleScope },
  class_binding: { select: classScope },
  class_type_binding: { select: classScope },
  if_expression: { flow: 'if', decision: true, alternative: node => childrenOf(node, 'else_clause')[0] ?? null },
  else_clause: { flow: 'else', chainedAlternative: true },
  match_expression: nested,
  try_expression: nested,
  match_case: { decision: refutableArm },
  guard: { flow: 'nest', decision: true },
  for_expression: { flow: 'nest', decision: true },
  while_expression: { flow: 'nest', decision: true },
};

const grammar: Omit<LanguageUnit, 'language' | 'asset'> = {
  tool: { package: provenance.package, version: provenance.version },
  prepareSource: text => text,
  columns: 'codepoints',
  name,
  rules,
  parens: new Set(['parenthesized_expression']),
  comments: new Set(['comment']),
  extras: new Set(),
  logicalTypes: new Set(['infix_expression']),
  logicalOperators: new Set(['&', '&&', '||', 'or']),
  logicalOperatorSpelling: true,
  logicalCognitive: 'sequence',
  moduleDepthLabel: 'Module control-flow depth',
  tokens: {
    candidates: new Set(['class_binding', 'class_type_binding', 'fun_expression', 'function_expression', 'let_binding',
      'match_case', 'match_expression', 'method_definition', 'module_binding', 'module_type_definition', 'sequence_expression',
      'value_specification']),
    kinds: new Map([
      ['number', 'number'], ['string', 'string'], ['quoted_string', 'string'], ['character', 'character'],
      ['true', 'boolean'], ['false', 'boolean'],
    ]),
  },
};

export const ocamlLanguage = {
  id: 'ocaml', label: 'OCaml', color: '#ef7a08', extensions: ['.ml', '.mli'],
  measures: [...measures, 'classes' as const], syntax: ocamlSyntax,
};

export const ocaml: LanguageUnit = {
  ...grammar, language: { ...ocamlLanguage, extensions: ['.ml'] },
  asset: new URL('../resources/ocaml.wasm', import.meta.url),
};

export const ocamlInterface: LanguageUnit = {
  ...grammar, language: { ...ocamlLanguage, extensions: ['.mli'] },
  asset: new URL('../resources/ocaml_interface.wasm', import.meta.url),
};
