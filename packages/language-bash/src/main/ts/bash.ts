import { measures } from '@repometry/tree-sitter';
import type { LanguageUnit as Grammar } from '@repometry/tree-sitter';
import manifest from '../resources/grammar.json' with { type: 'json' };

type Node = Parameters<Grammar['name']>[0];

const branch = { flow: 'nest', decision: true } as const;
const returns = { exit: 'return' } as const;

function alternatives(child: Node): readonly Node[] | undefined {
  return child.type === 'elif_clause' || child.type === 'else_clause' ? [child] : undefined;
}

function caseBranch(node: Node): number {
  const patterns = node.childrenForFieldName('value');
  return Number(patterns.length > 0 && !patterns.some(pattern => pattern.text === '*'));
}

const tokens: Grammar['tokens'] = {
  candidates: new Set([
    'function_definition', 'compound_statement', 'subshell', 'do_group', 'if_statement', 'elif_clause', 'else_clause',
    'for_statement', 'c_style_for_statement', 'while_statement', 'case_statement', 'case_item',
    'list', 'pipeline', 'command', 'test_command', 'redirected_statement', 'variable_assignment',
  ]),
  kinds: new Map([
    ['variable_name', 'identifier'],
    ['number', 'number'],
    ['raw_string', 'string'],
    ['ansi_c_string', 'string'],
    ['string_content', 'string-fragment'],
  ]),
};

export const bash: Grammar = {
  language: { id: 'bash', label: 'Bash', color: '#89e051', extensions: ['.sh', '.bash'], measures },
  tool: { package: manifest.package, version: manifest.version },
  asset: new URL('../resources/tree-sitter.wasm', import.meta.url),
  prepareSource: text => text,
  columns: 'codepoints',
  name: node => node.childForFieldName('name')?.text,
  recoverDeclarations: true,
  rules: {
    function_definition: { flow: 'function', requiresBody: true },
    if_statement: { flow: 'if', decision: true, alternativeBranches: alternatives },
    elif_clause: { flow: 'elif', decision: true },
    else_clause: { flow: 'else' },
    for_statement: branch,
    c_style_for_statement: branch,
    while_statement: branch,
    ternary_expression: branch,
    case_statement: { flow: 'nest' },
    case_item: { decision: caseBranch },
    command: { select: node => node.childForFieldName('name')?.text === 'return' ? returns : undefined },
  },
  parens: new Set(['parenthesized_expression']),
  comments: new Set(['comment']),
  extras: new Set(),
  logicalTypes: new Set(['binary_expression', 'list']),
  logicalOperators: new Set(['&&', '||']),
  logicalCognitive: 'sequence',
  moduleDepthLabel: 'Module control-flow depth',
  tokens,
};
