import type { LanguageConfig as Grammar } from '@repometry/tree-sitter';
import manifest from '../resources/grammar.json' with { type: 'json' };

// perlsyn, perlop and perlpod: compound statements, declarations, named operators and POD blocks that open with =pod
// or a heading; markers such as =for are left out, since they also start ordinary code like `$x=format`.
const perlSyntax: NonNullable<Grammar['language']['syntax']> = {
  lineComments: ['#'],
  blockComments: ['=pod', '=head1', '=head2', '=head3', '=head4'].map(start => [start, '=cut'] as const),
  strings: [{ quote: '"' }, { quote: "'" }, { quote: '`' }],
  keywords: ['BEGIN', 'END', '__DATA__', '__END__', 'and', 'cmp', 'continue', 'default', 'defined', 'do', 'else', 'elsif',
    'eq', 'for', 'foreach', 'ge', 'given', 'gt', 'if', 'last', 'le', 'local', 'lt', 'my', 'ne', 'next', 'no', 'not',
    'or', 'our', 'package', 'redo', 'require', 'return', 'state', 'sub', 'undef', 'unless', 'until', 'use', 'when',
    'while', 'xor'],
  regexAfter: ['and', 'grep', 'if', 'join', 'not', 'or', 'return', 'split', 'unless', 'until', 'when', 'while', 'xor'],
};

type Node = Parameters<NonNullable<Grammar['name']>>[0];

const signatures = new Set(['mandatory_parameter', 'optional_parameter', 'named_parameter', 'slurpy_parameter']);
const regexTypes = ['match_regexp', 'quoted_regexp', 'substitution_regexp', 'transliteration_expression'];
const shortCircuitAssignments = new Set(['&&=', '||=', '//=']);

function parameterCount(node: Node): number {
  const signature = node.namedChildren.find(child => child.type === 'signature');
  return signature?.namedChildren.filter(child => signatures.has(child.type)).length ?? 0;
}

function alternative(node: Node): Node | null {
  return node.namedChildren.find(child => child.type === 'elsif' || child.type === 'else') ?? null;
}

const callable = { flow: 'function', requiresBody: true, parameters: parameterCount } as const;
const bracedType = {
  flow: 'class', requiresBody: true, body: (node: Node) => node.namedChildren.filter(child => child.type === 'block'),
} as const;
const condition = { flow: 'if', decision: true, alternative } as const;
const nesting = { flow: 'nest', decision: true } as const;

const tokens: Grammar['tokens'] = {
  candidates: new Set([
    'anonymous_array_expression', 'anonymous_hash_expression', 'anonymous_method_expression', 'anonymous_subroutine_expression',
    'assignment_expression', 'block', 'block_statement', 'class_statement', 'conditional_expression', 'conditional_statement',
    'cstyle_for_statement', 'do_expression', 'else', 'elsif', 'eval_expression', 'expression_statement', 'for_statement',
    'function_call_expression', 'loop_statement', 'method_call_expression', 'method_declaration_statement', 'package_statement',
    'postfix_conditional_expression', 'postfix_for_expression', 'postfix_loop_expression', 'return_expression', 'role_statement',
    'subroutine_declaration_statement', 'try_statement', 'variable_declaration',
  ]),
  kinds: new Map([
    ['identifier', 'identifier'], ['bareword', 'identifier'], ['varname', 'identifier'], ['package', 'identifier'],
    ['number', 'number'], ['string_literal', 'string'], ['interpolated_string_literal', 'string'], ['heredoc_content', 'string'],
    ['boolean', 'boolean'], ['undef_expression', 'undefined'], ...regexTypes.map(type => [type, 'regexp'] as const),
  ]),
  literalsWithComments: new Set(['interpolated_string_literal', 'heredoc_content']),
  // The scanner records each regex as a whole token. Keep its spelling in both fingerprints.
  normalize: (_type, text, kind) => [text, kind === 'regexp' ? undefined : kind],
};

export const perl: Grammar = {
  language: { id: 'perl', label: 'Perl', color: '#0298c3', extensions: ['.pl', '.pm'], syntax: perlSyntax },
  tool: { package: manifest.package, version: manifest.version },
  asset: new URL('../resources/tree-sitter.wasm', import.meta.url),
  lineBreaks: /\r\n|[\r\n]/g,
  recoverDeclarations: true,
  rules: {
    subroutine_declaration_statement: callable,
    method_declaration_statement: callable,
    anonymous_subroutine_expression: callable,
    anonymous_method_expression: callable,
    class_statement: bracedType,
    role_statement: bracedType,
    conditional_statement: condition,
    elsif: condition,
    else: { flow: 'else' },
    conditional_expression: nesting,
    loop_statement: nesting,
    for_statement: nesting,
    cstyle_for_statement: nesting,
    postfix_conditional_expression: nesting,
    postfix_loop_expression: nesting,
    postfix_for_expression: nesting,
    block: { select: node => {
      const parent = node.parent;
      return parent?.type === 'try_statement' && parent.childForFieldName('catch_block')?.id === node.id ? nesting : undefined;
    } },
    binary_expression: { decision: node => Number(node.childForFieldName('operator')?.type === '//') },
    assignment_expression: { decision: node => Number(shortCircuitAssignments.has(node.childForFieldName('operator')?.type ?? '')) },
    loopex_expression: { exit: 'label' },
    goto_expression: { exit: 'label' },
    return_expression: { exit: 'return' },
  },
  comments: new Set(['comment', 'pod']), extras: new Set(['data_section', 'eof_marker']),
  logicalTypes: new Set(['binary_expression', 'lowprec_logical_expression']), logicalOperators: new Set(['&&', '||', 'and', 'or']),
  tokens,
};
