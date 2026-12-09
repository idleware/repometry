import type { LanguageConfig as Grammar } from '@repometry/tree-sitter';
import manifest from '../resources/grammar.json' with { type: 'json' };

const zigSyntax: NonNullable<Grammar['language']['syntax']> = {
  lineComments: ['//'],
  strings: [{ quote: '"' }, { quote: "'" }],
  keywords: [
    'addrspace', 'align', 'allowzero', 'and', 'anyframe', 'anytype', 'asm', 'break', 'callconv',
    'catch', 'comptime', 'const', 'continue', 'defer', 'else', 'enum', 'errdefer', 'error', 'export', 'extern',
    'fn', 'for', 'if', 'inline', 'linksection', 'noalias', 'noinline', 'nosuspend', 'opaque', 'or', 'orelse', 'packed', 'pub',
    'resume', 'return', 'struct', 'suspend', 'switch', 'test', 'threadlocal', 'try', 'union',
    'unreachable', 'var', 'volatile', 'while',
  ],
};

type Node = Parameters<NonNullable<Grammar['name']>>[0];

const containers = ['struct_declaration', 'union_declaration', 'enum_declaration', 'opaque_declaration'];
const loops = ['for_expression', 'for_statement', 'while_expression', 'while_statement'];
const comments = new Set(['comment']);
const branch = { flow: 'nest', decision: true } as const;
const labeledJump = { exit: 'label' } as const;

function name(node: Node): string | undefined {
  if (node.type === 'test_declaration') {
    const written = node.namedChildren.find(child => child.type === 'string' || child.type === 'identifier')?.text;
    return written && 'test ' + written;
  }
  if (containers.includes(node.type) && node.parent?.type === 'variable_declaration') {
    return node.parent.namedChildren.find(child => child.type === 'identifier')?.text;
  }
  return node.childForFieldName('name')?.text;
}

function parameters(node: Node): number {
  const list = node.namedChildren.find(child => child.type === 'parameters');
  return list?.namedChildren.filter(child => child.type === 'parameter').length ?? 0;
}

function containerBody(node: Node): readonly Node[] {
  const children = node.children;
  const open = children.findIndex(child => child.type === '{');
  return open === -1 ? [] : children.slice(open + 1).filter(child => child.isNamed && !comments.has(child.type));
}

function alternative(node: Node): Node | null {
  const children = node.children;
  const wrapped = children.find(child => child.type === 'else_clause');
  if (wrapped) return wrapped;
  const marker = children.findIndex(child => child.type === 'else');
  return marker === -1 ? null : children.slice(marker + 1).find(child => child.isNamed && !comments.has(child.type)) ?? null;
}

const conditional = { flow: 'if', decision: true, alternative } as const;
const jump = { select: (node: Node) => node.namedChildren.some(child => child.type === 'break_label') ? labeledJump : undefined };

const tokens: Grammar['tokens'] = {
  candidates: new Set([
    ...containers, ...loops,
    'function_declaration', 'test_declaration', 'block', 'block_expression', 'variable_declaration',
    'if_statement', 'if_expression', 'else_clause', 'switch_expression', 'switch_case',
    'assignment_expression', 'expression_statement', 'return_expression', 'catch_expression',
  ]),
  kinds: new Map([
    ['identifier', 'identifier'],
    ['integer', 'integer'],
    ['float', 'float'],
    ['character', 'character'],
    ['string', 'string'],
    ['multiline_string', 'string'],
    ['boolean', 'boolean'],
  ]),
};

export const zig: Grammar = {
  language: { id: 'zig', label: 'Zig', color: '#ec915c', extensions: ['.zig'], syntax: zigSyntax },
  tool: { package: manifest.package, version: manifest.version },
  asset: new URL('../resources/tree-sitter.wasm', import.meta.url),
  name,
  recoverDeclarations: true,
  rules: {
    function_declaration: { flow: 'function', requiresBody: true, parameters },
    test_declaration: { flow: 'function', requiresBody: true, body: node => node.namedChildren.filter(child => child.type === 'block') },
    ...Object.fromEntries(containers.map(type => [type, { flow: 'class', body: containerBody }])),
    ...Object.fromEntries(loops.map(type => [type, branch])),
    if_statement: conditional,
    if_expression: conditional,
    else_clause: { flow: 'else', chainedAlternative: true },
    switch_expression: { flow: 'nest' },
    switch_case: { decision: node => Number(!node.children.some(child => child.type === 'else')) },
    catch_expression: branch,
    try_expression: { decision: true },
    binary_expression: { decision: node => Number(node.childForFieldName('operator')?.type === 'orelse') },
    return_expression: { exit: 'return' },
    break_expression: jump,
    continue_expression: jump,
  },
  comments,
  logicalTypes: new Set(['binary_expression']),
  logicalOperators: new Set(['and', 'or']),
  moduleDepthLabel: 'Module control-flow depth',
  tokens,
};
