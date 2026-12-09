import type { LanguageConfig as Grammar } from '@repometry/tree-sitter';
import manifest from '../resources/grammar.json' with { type: 'json' };

const pascalSyntax: NonNullable<Grammar['language']['syntax']> = {
  lineComments: ['//'], blockComments: [['{', '}'], ['(*', '*)']],
  strings: [{ quote: "'", raw: true, doubleEnd: true }],
  keywords: ['and', 'array', 'as', 'begin', 'case', 'class', 'const', 'constructor', 'destructor', 'do', 'downto', 'else',
    'end', 'except', 'exit', 'false', 'finally', 'for', 'function', 'goto', 'if', 'implementation', 'in', 'interface',
    'is', 'nil', 'not', 'of', 'on', 'or', 'procedure', 'program', 'property', 'raise', 'record', 'repeat', 'then',
    'to', 'true', 'try', 'type', 'unit', 'until', 'uses', 'var', 'while', 'with'].flatMap(keyword => [keyword, keyword.toUpperCase()]),
};

type Node = Parameters<NonNullable<Grammar['name']>>[0];
const types = ['declClass', 'declHelper', 'declIntf'];
const routines = ['defProc', 'lambda'];
const decision = { flow: 'nest', decision: true } as const;
const pascalType = { id: 'pascal', label: 'Delphi/Pascal', color: '#e3f171', extensions: ['.pas', '.dpr', '.lpr'], syntax: pascalSyntax } as const;

function heading(node: Node) {
  return node.childForFieldName('header') ?? node;
}

function name(node: Node): string | undefined {
  return (types.includes(node.type) ? node.parent : heading(node))?.childForFieldName('name')?.text;
}

function parameters(node: Node): number {
  return heading(node).childForFieldName('args')?.namedChildren.reduce((sum, group) =>
    sum + group.childrenForFieldName('name').filter(child => child.type === 'identifier').length, 0) ?? 0;
}

function body(node: Node): readonly Node[] {
  return [...node.childrenForFieldName('local').filter(child => child.type === 'defProc'), ...node.childrenForFieldName('body')];
}

function alternate(node: Node): Node | null {
  return node.childForFieldName('else');
}

function namedExit(node: Node) {
  const expression = node.firstNamedChild;
  const identifier = expression?.type === 'exprCall' ? expression.childForFieldName('entity') : expression;
  return identifier?.type === 'identifier' && identifier.text.toLowerCase() === 'exit' ? { exit: 'return' as const } : undefined;
}

const callable = { flow: 'function', requiresBody: true, body, parameters } as const;
const classScope = { flow: 'class', requiresBody: true, body: (node: Node) =>
  node.namedChildren.some(child => child.type === 'kEnd') ? node.namedChildren : [] } as const;

export const pascal: Grammar = {
  language: { ...pascalType, extensions: [...pascalType.extensions, '.inc', '.pp'] },
  tool: { package: manifest.package, version: manifest.version },
  asset: new URL('../resources/tree-sitter.wasm', import.meta.url),
  name, recoverDeclarations: true,
  rules: {
    defProc: callable, lambda: callable,
    ...Object.fromEntries(types.map(type => [type, classScope])),
    if: { flow: 'if', decision: true },
    ifElse: { flow: 'if', decision: true, alternative: alternate },
    for: decision, foreach: decision, while: decision, repeat: decision,
    case: { flow: 'nest' }, caseCase: { decision: true },
    try: { decision: node => Number(node.childrenForFieldName('except').some(child => child.type === 'statements')) },
    exceptionHandler: decision,
    goto: { exit: 'label' }, statement: { select: namedExit },
  },
  parens: new Set(['exprParens']), extras: new Set(['pp']),
  logicalTypes: new Set(['exprBinary']), logicalOperators: new Set(['kAnd', 'kOr']),
  tokens: {
    candidates: new Set([...types, ...routines, 'if', 'ifElse', 'assignment', 'block', 'case', 'exceptionHandler',
      'for', 'foreach', 'repeat', 'statement', 'try', 'while']),
    kinds: new Map([['identifier', 'identifier'], ['literalNumber', 'number'], ['literalString', 'string'],
      ['kTrue', 'boolean'], ['kFalse', 'boolean'], ['kNil', 'null']]),
  },
};
