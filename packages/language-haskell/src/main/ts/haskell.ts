import { measures } from '@repometry/tree-sitter';
import type { LanguageUnit as Grammar } from '@repometry/tree-sitter';
import { haskellType } from '@repometry/core/internal/model/file-types.js';
import manifest from '../resources/grammar.json' with { type: 'json' };

type Node = Parameters<Grammar['name']>[0];

function name(node: Node): string | undefined {
  const head = node.childForFieldName('parens') ?? node;
  const infix = head.namedChildren.find(child => child.type === 'infix');
  return (head.childForFieldName('name') ?? infix?.childForFieldName('operator'))?.text;
}

function contents(node: Node): readonly Node[] {
  return [...node.childrenForFieldName('match'), ...node.childrenForFieldName('binds')];
}

function parameters(node: Node): number {
  const head = node.childForFieldName('parens') ?? node;
  const patterns = head.childForFieldName('patterns');
  if (patterns) return patterns.namedChildCount;
  return head.namedChildren.some(child => child.type === 'infix') ? 2 : 0;
}

const decision = { flow: 'nest', decision: true } as const;

export const haskell: Grammar = {
  language: { ...haskellType, measures },
  tool: { package: manifest.package, version: manifest.version },
  asset: new URL('../resources/tree-sitter.wasm', import.meta.url),
  prepareSource: text => text,
  lineBreaks: /\r\n|[\r\n]/g,
  columns: 'codepoints',
  name,
  recoverDeclarations: true,
  rules: {
    function: { flow: 'function', body: contents, requiresBody: true, parameters },
    lambda: { flow: 'function', body: node => node.childrenForFieldName('expression'), requiresBody: true, parameters },
    lambda_case: { flow: 'function', body: node => node.childrenForFieldName('alternatives'), requiresBody: true,
      parameters: () => 1 },
    conditional: { flow: 'if', decision: true, alternative: node => node.childForFieldName('else') },
    case: { flow: 'nest' },
    alternative: decision,
    match: { select: node => node.childForFieldName('guards') ? decision : undefined },
  },
  parens: new Set(['parens']),
  comments: new Set(['comment', 'haddock']),
  extras: new Set(),
  logicalTypes: new Set(['infix']),
  logicalOperators: new Set(['&&', '||']),
  logicalOperatorSpelling: true,
  logicalCognitive: 'sequence',
  moduleDepthLabel: 'Module · Control-flow depth',
  tokens: {
    candidates: new Set(['function', 'bind', 'lambda', 'lambda_case', 'alternative', 'conditional',
      'case', 'match', 'do', 'let_in', 'list_comprehension', 'data_type', 'class', 'instance']),
    kinds: new Map([['variable', 'identifier'], ['constructor', 'identifier'], ['string', 'string'],
      ['char', 'character'], ['integer', 'number'], ['float', 'number']]),
  },
};
