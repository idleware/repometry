import type { LanguageConfig as Grammar } from '@repometry/tree-sitter';
import manifest from '../resources/grammar.json' with { type: 'json' };

const fsharpSyntax: NonNullable<Grammar['language']['syntax']> = {
  lineComments: ['//'],
  blockComments: [['(*', '*)']],
  nestedBlockComments: true,
  strings: [{ quote: '"""', raw: true, multiline: true }, { quote: '@"', end: '"', raw: true, doubleEnd: true },
    { quote: '"' }],
  keywords: ['abstract', 'and', 'as', 'assert', 'base', 'begin', 'class', 'default', 'delegate', 'do', 'done',
    'downcast', 'downto', 'elif', 'else', 'end', 'exception', 'extern', 'false', 'finally', 'fixed', 'for',
    'fun', 'function', 'if', 'in', 'inherit', 'inline', 'interface', 'internal', 'lazy', 'let', 'match', 'member',
    'module', 'mutable', 'namespace', 'new', 'null', 'of', 'open', 'or', 'override', 'private', 'public',
    'rec', 'return', 'static', 'struct', 'then', 'to', 'true', 'try', 'type', 'upcast', 'use', 'val', 'when',
    'while', 'with', 'yield'],
};

type Node = Parameters<NonNullable<Grammar['name']>>[0];

function child(node: Node | undefined, type: string): Node | undefined {
  return node?.namedChildren.find(member => member.type === type);
}

function functionName(left: Node | undefined): string | undefined {
  return left?.namedChildren.find(member => ['identifier', 'active_pattern', 'op_identifier'].includes(member.type))?.text;
}

function declarationName(node: Node): string | undefined {
  if (node.type === 'method_or_prop_defn') return node.childForFieldName('name')?.childForFieldName('method')?.text;
  if (node.type === 'additional_constr_defn') return 'new';
  if (node.type === 'type_definition') return node.namedChildren.find(member => child(member, 'type_name'))
    ?.namedChildren.find(member => member.type === 'type_name')?.childForFieldName('type_name')?.text;
  if (node.type === 'fun_expression' || node.type === 'function_expression') {
    const parent = node.parent;
    if (parent?.type === 'function_or_value_defn' && parent.childForFieldName('body')?.id === node.id) {
      return child(child(parent, 'value_declaration_left'), 'identifier_pattern')?.text;
    }
  }
  if (node.type !== 'function_or_value_defn') return;
  const left = child(node, 'function_declaration_left');
  return functionName(left) ?? child(child(node, 'value_declaration_left'), 'identifier_pattern')?.text;
}

function lambdaParameters(node: Node): number {
  return child(node, 'argument_patterns')?.namedChildCount ?? Number(node.type === 'function_expression');
}

function bindingParameters(left: Node | undefined): number {
  return child(left, 'argument_patterns')?.namedChildCount ?? 0;
}

function functionRegions(group: Node) {
  const bodies = group.childrenForFieldName('body');
  if (bodies.length < 2) return;
  const bodyIds = new Set(bodies.map(body => body.id));
  const regions = [];
  let start = group.startIndex;
  let left: Node | undefined;
  for (const member of group.children) {
    if (member.type === 'and') {
      start = member.startIndex;
      left = undefined;
    } else if (member.type === 'function_declaration_left') {
      left = member;
    } else if (left && bodyIds.has(member.id)) {
      regions.push({ start, end: member.endIndex, body: member, name: functionName(left), parameters: bindingParameters(left) });
      left = undefined;
    }
  }
  return regions;
}

const binding = { flow: 'function', requiresBody: true, functionRegions,
  parameters: (node: Node) => bindingParameters(child(node, 'function_declaration_left')),
} as const;

const typeScope = { flow: 'class', body: (node: Node) => node.namedChildren,
  countsAsClass: (node: Node) => Boolean(child(node, 'anon_type_defn') || child(node, 'interface_type_defn')),
} as const;
const decision = { flow: 'nest', decision: true } as const;

export const fsharp: Grammar = {
  language: { id: 'fsharp', label: 'F#', color: '#b845fc', extensions: ['.fs', '.fsi', '.fsx'], syntax: fsharpSyntax },
  tool: { package: manifest.package, version: manifest.version },
  asset: new URL('../resources/tree-sitter.wasm', import.meta.url),
  prepareSource: text => text.replace(/^\uFEFF/, ' '),
  lineBreaks: /\r\n|[\r\n]/g,
  name: declarationName,
  recoverDeclarations: true,
  trimObservationComments: true,
  rules: {
    function_or_value_defn: { select: node => child(node, 'function_declaration_left') ? binding : undefined },
    fun_expression: { flow: 'function', requiresBody: true, body: node => node.namedChildren.slice(1), parameters: lambdaParameters },
    function_expression: { flow: 'function', requiresBody: true, body: node => node.namedChildren, parameters: () => 1 },
    method_or_prop_defn: { flow: 'function', requiresBody: true,
      body: node => node.childrenForFieldName('args').length && node.children.some(child => child.type === '=')
        ? node.namedChildren.slice(-1) : [],
      parameters: node => node.childrenForFieldName('args').length },
    additional_constr_defn: { flow: 'function', requiresBody: true, body: node => node.namedChildren.slice(-1), parameters: () => 1 },
    type_definition: typeScope,
    if_expression: { flow: 'if', decision: true, alternative: node => node.childForFieldName('else'),
      alternativeBranches: node => node.type === 'elif_expression' ? [node] : undefined },
    elif_expression: { flow: 'elif', decision: true },
    match_expression: { flow: 'nest' },
    rule: { flow: 'clause', decision: node => 1 + Number(node.childForFieldName('guard') !== null) },
    for_expression: decision,
    while_expression: decision,
  },
  parens: new Set(['paren_expression']),
  comments: new Set(['line_comment', 'block_comment', 'xml_doc']),
  logicalTypes: new Set(['infix_expression']),
  logicalOperators: new Set(['&&', '||', 'or']),
  logicalOperatorSpelling: true,
  logicalOperatorToken: 'infix_op',
  tokens: {
    candidates: new Set(['function_or_value_defn', 'function_expression', 'fun_expression', 'method_or_prop_defn',
      'if_expression', 'match_expression', 'rule', 'try_expression', 'for_expression', 'while_expression']),
    kinds: new Map([['identifier', 'identifier'], ['string', 'string'], ['char', 'character'],
      ['int', 'number'], ['float', 'number']]),
  },
};
