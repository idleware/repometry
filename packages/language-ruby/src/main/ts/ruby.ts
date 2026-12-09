import type { LanguageConfig as Grammar } from '@repometry/tree-sitter';
import manifest from '../resources/grammar.json' with { type: 'json' };

// Ruby documentation, syntax/keywords.rdoc; `defined?` is listed without its question mark. An embedded =begin
// document is left out: its marker counts only at a line's start, and `x=begin` would open it anywhere.
const rubySyntax: NonNullable<Grammar['language']['syntax']> = {
  lineComments: ['#'],
  strings: [{ quote: '"' }, { quote: "'" }, { quote: '`' }],
  keywords: ['BEGIN', 'END', '__ENCODING__', '__FILE__', '__LINE__', 'alias', 'and', 'begin', 'break', 'case', 'class',
    'def', 'defined', 'do', 'else', 'elsif', 'end', 'ensure', 'false', 'for', 'if', 'in', 'module', 'next', 'nil', 'not',
    'or', 'redo', 'rescue', 'retry', 'return', 'self', 'super', 'then', 'true', 'undef', 'unless', 'until', 'when',
    'while', 'yield'],
  regexAfter: ['and', 'case', 'elsif', 'if', 'in', 'not', 'or', 'return', 'then', 'unless', 'until', 'when', 'while'],
};

type Node = Parameters<NonNullable<Grammar['name']>>[0];

function name(node: Node): string | undefined {
  const simple = node.childForFieldName('name')?.text;
  if (!simple) return undefined;
  const names = [simple];
  // Modules contribute to qualified names without being counted as classes.
  let child = node;
  for (let scope = node.parent; scope; child = scope, scope = scope.parent) {
    if (scope.childForFieldName('body')?.id !== child.id) continue;
    if (scope.type === 'class' || scope.type === 'method' || scope.type === 'singleton_method') break;
    if (scope.type === 'module') {
      const module = scope.childForFieldName('name')?.text;
      if (module) names.push(module);
    }
  }
  return names.reverse().join('.');
}

const tokens: Grammar['tokens'] = {
  candidates: new Set(['method', 'singleton_method', 'lambda', 'class', 'singleton_class', 'module',
    'body_statement', 'block_body', 'do', 'then', 'else', 'ensure', 'assignment', 'operator_assignment',
    'call', 'return', 'begin', 'if', 'unless', 'elsif', 'while', 'until', 'for', 'case', 'case_match',
    'when', 'in_clause', 'rescue', 'conditional', 'if_modifier', 'unless_modifier', 'while_modifier',
    'until_modifier', 'rescue_modifier']),
  kinds: new Map([
    ['identifier', 'identifier'], ['constant', 'constant'], ['instance_variable', 'instance_variable'],
    ['class_variable', 'class_variable'], ['global_variable', 'global_variable'],
    ['integer', 'integer'], ['float', 'float'], ['string_content', 'string_content'],
    ['heredoc_content', 'heredoc_content'], ['simple_symbol', 'simple_symbol'],
    ['true', 'boolean'], ['false', 'boolean'], ['nil', 'nil'],
  ]),
};

export const ruby: Grammar = {
  language: { id: 'ruby', label: 'Ruby', color: '#701516', extensions: ['.rb'], syntax: rubySyntax },
  tool: { package: manifest.package, version: manifest.version },
  asset: new URL('../resources/tree-sitter.wasm', import.meta.url),
  recoverDeclarations: true,
  name,
  rules: {
    method: { flow: 'function' }, singleton_method: { flow: 'function' }, lambda: { flow: 'function' },
    class: { flow: 'class' }, singleton_class: { flow: 'class' },
    if: { flow: 'if', decision: true }, unless: { flow: 'if', decision: true },
    // An elsif owns the next alternative, just like the initial if.
    elsif: { flow: 'if', decision: true },
    else: { flow: 'else', elseCognitive: node => {
      const parent = node.parent?.type;
      return parent !== 'case' && parent !== 'case_match';
    } },
    while: { flow: 'nest', decision: true }, until: { flow: 'nest', decision: true }, for: { flow: 'nest', decision: true },
    case: { flow: 'nest' }, when: { decision: true },
    case_match: { flow: 'nest' }, in_clause: { decision: true },
    if_guard: { decision: true }, unless_guard: { decision: true },
    rescue: { flow: 'nest', decision: true }, rescue_modifier: { flow: 'nest', decision: true },
    conditional: { flow: 'nest', decision: true },
    if_modifier: { flow: 'nest', decision: true }, unless_modifier: { flow: 'nest', decision: true },
    while_modifier: { flow: 'nest', decision: true }, until_modifier: { flow: 'nest', decision: true },
    return: { exit: 'return' },
  },
  parens: new Set(['parenthesized_statements']),
  extras: new Set(['empty_statement']),
  logicalTypes: new Set(['binary']), logicalOperators: new Set(['&&', '||', 'and', 'or']), logicalCognitive: 'parent',
  tokens,
};
