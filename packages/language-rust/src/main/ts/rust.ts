import type { LanguageConfig as Grammar } from '@repometry/tree-sitter';
import manifest from '../resources/grammar.json' with { type: 'json' };

const rustSyntax: NonNullable<Grammar['language']['syntax']> = {
  lineComments: ['//'],
  blockComments: [['/*', '*/']],
  nestedBlockComments: true,
  strings: [
    ...['r', 'br', 'cr'].flatMap(prefix => Array.from({ length: 8 - prefix.length }, (_, count) => {
      const hashes = '#'.repeat(count);
      return { quote: prefix + hashes + '"', end: '"' + hashes, raw: true, multiline: true };
    })),
    { quote: '"' },
  ],
  stringPrefixes: ['b', 'c'],
  keywords: ['as', 'async', 'await', 'break', 'const', 'continue', 'crate', 'dyn', 'else', 'enum', 'extern', 'false',
    'fn', 'for', 'if', 'impl', 'in', 'let', 'loop', 'match', 'mod', 'move', 'mut', 'pub', 'ref', 'return', 'self',
    'Self', 'static', 'struct', 'super', 'trait', 'true', 'type', 'unsafe', 'use', 'where', 'while', 'abstract',
    'become', 'box', 'do', 'final', 'gen', 'macro', 'override', 'priv', 'try', 'typeof', 'unsized', 'virtual',
    'yield'],
};

type Node = Parameters<NonNullable<Grammar['name']>>[0];

const classTypes = ['struct_item', 'enum_item', 'union_item', 'trait_item'];
const functionTypes = ['function_item', 'closure_expression'];
const loops = ['for_expression', 'while_expression', 'loop_expression'];
const comments = new Set(['line_comment', 'block_comment']);

function name(node: Node): string | undefined {
  const simple = node.childForFieldName('name')?.text;
  if (!simple) return undefined;
  const scopes = [simple];
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (classTypes.includes(parent.type) || functionTypes.includes(parent.type)) break;
    const scope = enclosingScope(parent);
    if (scope) scopes.unshift(scope);
  }
  return scopes.join('.');
}

function enclosingScope(node: Node): string | undefined {
  if (node.type === 'mod_item') return node.childForFieldName('name')?.text;
  if (node.type !== 'impl_item') return undefined;
  const type = node.childForFieldName('type')?.text;
  const trait = node.childForFieldName('trait')?.text;
  return type && trait ? `<${type} as ${trait}>` : type;
}

function parameters(node: Node): number {
  const list = node.childForFieldName('parameters');
  if (!list) return 0;
  // A closure's bare underscore is anonymous. Its destructuring pattern is a single parameter.
  return list.children.filter(child =>
    child.type === '_' || (child.isNamed && !comments.has(child.type) && child.type !== 'attribute_item')).length;
}

function matchArm(node: Node): number {
  const pattern = node.childForFieldName('pattern')?.children.find(child => !comments.has(child.type));
  return Number(pattern !== undefined && pattern.type !== '_');
}

function hasField(field: string): (node: Node) => number {
  return node => Number(node.childForFieldName(field) !== null);
}

const tokens: Grammar['tokens'] = {
  candidates: new Set([
    ...classTypes, ...functionTypes, ...loops,
    'block', 'declaration_list', 'expression_statement', 'if_expression', 'impl_item', 'let_declaration',
    'macro_definition', 'macro_invocation', 'match_arm', 'match_block', 'match_expression', 'mod_item', 'return_expression',
  ]),
  kinds: new Map([
    ['identifier', 'identifier'], ['type_identifier', 'identifier'], ['field_identifier', 'identifier'],
    ['integer_literal', 'integer'], ['float_literal', 'float'], ['char_literal', 'character'],
    ['string_literal', 'string'], ['raw_string_literal', 'string'], ['boolean_literal', 'boolean'],
  ]),
};

export const rust: Grammar = {
  language: { id: 'rust', label: 'Rust', color: '#dea584', extensions: ['.rs'], syntax: rustSyntax },
  tool: { package: manifest.package, version: manifest.version },
  asset: new URL('../resources/tree-sitter.wasm', import.meta.url),
  name,
  recoverDeclarations: true,
  rules: {
    ...Object.fromEntries(classTypes.map(type => [type, { flow: 'class', requiresBody: type !== 'struct_item' }])),
    ...Object.fromEntries(functionTypes.map(type => [type, { flow: 'function', requiresBody: true, parameters }])),
    ...Object.fromEntries(loops.map(type => [type, { flow: 'nest', decision: true }])),
    if_expression: { flow: 'if', decision: true },
    else_clause: { flow: 'else', chainedAlternative: true },
    match_expression: { flow: 'nest' },
    match_arm: { decision: matchArm },
    match_pattern: { decision: hasField('condition') },
    let_declaration: { decision: hasField('alternative') },
    let_chain: { decision: node => node.children.filter(child => child.type === '&&').length },
    try_expression: { decision: true },
    return_expression: { exit: 'return' },
    continue_expression: { exit: 'label' },
  },
  comments,
  logicalTypes: new Set(['binary_expression']),
  logicalOperators: new Set(['&&', '||']),
  moduleDepthLabel: 'Module control-flow depth',
  tokens,
};
