import type { LanguageConfig as Grammar } from '@repometry/tree-sitter';
import manifest from '../resources/grammar.json' with { type: 'json' };

const juliaSyntax: NonNullable<Grammar['language']['syntax']> = {
  lineComments: ['#'],
  blockComments: [['#=', '=#']],
  nestedBlockComments: true,
  strings: [{ quote: '"""', multiline: true }, { quote: '"' }, { quote: '`', multiline: true }],
  keywords: ['abstract', 'baremodule', 'begin', 'break', 'catch', 'const', 'continue', 'do', 'else', 'elseif',
    'end', 'export', 'false', 'finally', 'for', 'function', 'global', 'if', 'import', 'let', 'local',
    'macro', 'module', 'mutable', 'nothing', 'primitive', 'public', 'quote', 'return', 'struct', 'true',
    'try', 'type', 'using', 'where', 'while'],
};

type Node = Parameters<NonNullable<Grammar['name']>>[0];

function head(node: Node | undefined): Node | undefined {
  for (let part = node; part; part = part.firstNamedChild ?? undefined) {
    if (!['where_expression', 'typed_expression', 'signature', 'type_head', 'curly_expression', 'parenthesized_expression'].includes(part.type)) {
      return part;
    }
  }
}

function name(node: Node): string | undefined {
  if (node.type === 'arrow_function_expression') {
    const parent = node.parent;
    return parent?.type === 'assignment' && parent.firstNamedChild?.type === 'identifier'
      ? parent.firstNamedChild.text : undefined;
  }
  if (node.type === 'do_clause') return;
  const definition = head(node.firstNamedChild ?? undefined);
  const target = definition?.type === 'call_expression' ? head(definition.firstNamedChild ?? undefined) : definition;
  return target?.text;
}

function implementation(node: Node): readonly Node[] {
  return node.namedChildren.filter(child => child.type === 'block');
}

function argumentsOf(node: Node): readonly Node[] {
  const first = node.firstNamedChild;
  if (node.type === 'arrow_function_expression') return first?.type === 'argument_list' ? first.namedChildren : first ? [first] : [];
  if (node.type === 'do_clause') return node.namedChildren.filter(child => child.type !== 'block');
  const definition = head(first ?? undefined);
  return definition?.namedChildren.find(child => child.type === 'argument_list')?.namedChildren ?? [];
}

const decision = { flow: 'nest', decision: true } as const;
const callable = { flow: 'function', requiresBody: true, parameters: (node: Node) => argumentsOf(node).length } as const;
const shortMethod = { ...callable, body: (node: Node) => node.namedChildren.slice(2) };

export const julia: Grammar = {
  language: { id: 'julia', label: 'Julia', color: '#a270ba', extensions: ['.jl'], syntax: juliaSyntax },
  tool: { package: manifest.package, version: manifest.version },
  asset: new URL('../resources/tree-sitter.wasm', import.meta.url),
  lineBreaks: /\r\n|[\r\n]/g,
  name,
  recoverDeclarations: true,
  rules: {
    function_definition: { ...callable, body: implementation },
    macro_definition: { ...callable, body: implementation },
    assignment: { select: node => head(node.firstNamedChild ?? undefined)?.type === 'call_expression'
      && node.namedChild(1)?.text === '=' ? shortMethod : undefined },
    arrow_function_expression: { ...callable, body: node => node.namedChildren.slice(1) },
    do_clause: { ...callable, body: implementation },
    struct_definition: { flow: 'class', body: implementation },
    if_statement: { flow: 'if', decision: true, alternativeBranches: node =>
      node.type === 'elseif_clause' || node.type === 'else_clause' ? [node] : undefined },
    elseif_clause: { flow: 'elif', decision: true },
    else_clause: { flow: 'else' },
    ternary_expression: decision,
    for_statement: decision,
    for_clause: decision,
    while_statement: decision,
    if_clause: decision,
    catch_clause: decision,
    return_statement: { exit: 'return' },
  },
  comments: new Set(['line_comment', 'block_comment']),
  logicalTypes: new Set(['binary_expression']),
  logicalOperators: new Set(['&&', '||']),
  logicalOperatorSpelling: true,
  logicalOperatorToken: 'operator',
  tokens: {
    candidates: new Set(['function_definition', 'macro_definition', 'assignment', 'arrow_function_expression',
      'do_clause', 'block', 'if_statement', 'for_statement', 'while_statement', 'catch_clause', 'return_statement']),
    kinds: new Map([['identifier', 'identifier'], ['string_literal', 'string'], ['character_literal', 'character'],
      ['integer_literal', 'number'], ['float_literal', 'number']]),
  },
};
