import type { LanguageConfig as Grammar } from '@repometry/tree-sitter';
import manifest from '../resources/grammar.json' with { type: 'json' };

const fortranSyntax: NonNullable<Grammar['language']['syntax']> = {
  lineComments: ['!'],
  strings: [{ quote: "'", raw: true, doubleEnd: true }, { quote: '"', raw: true, doubleEnd: true }],
  keywords: ['allocate', 'associate', 'block', 'call', 'case', 'class', 'contains', 'continue', 'cycle',
    'deallocate', 'do', 'else', 'elseif', 'elsewhere', 'end', 'enddo', 'endif', 'exit', 'function', 'if', 'implicit',
    'interface', 'module', 'none', 'procedure', 'program', 'pure', 'recursive', 'return', 'select', 'stop',
    'submodule', 'subroutine', 'then', 'type', 'use', 'where', 'while'].flatMap(keyword => [keyword, keyword.toUpperCase()]),
};

type Node = Parameters<NonNullable<Grammar['name']>>[0];
const routines = ['function', 'subroutine', 'module_procedure'];
const modules = ['module', 'submodule'];
const decision = { flow: 'nest', decision: true } as const;

function statement(node: Node): Node | undefined {
  const type = node.type === 'derived_type_definition' ? 'derived_type_statement' : node.type + '_statement';
  return node.namedChildren.find(child => child.type === type);
}

function name(node: Node): string | undefined {
  const heading = statement(node);
  return heading?.childForFieldName('name')?.text ?? heading?.namedChildren.find(child =>
    child.type === 'name' || child.type === 'type_name')?.text;
}

function executableRoutine(node: Node) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.type === 'interface') return undefined;
    if (routines.includes(parent.type) || modules.includes(parent.type) || parent.type === 'program') break;
  }
  return routine;
}

const routine = { flow: 'function', body: (node: Node) => {
  const heading = statement(node);
  return node.namedChildren.filter(child => child.id !== heading?.id);
}, parameters: (node: Node) => statement(node)?.childForFieldName('parameters')?.namedChildCount ?? 0 } as const;
const moduleScope = { flow: 'class', countsAsClass: () => false, body: (node: Node) => node.namedChildren } as const;
const alternative = (node: Node) => node.type === 'elseif_clause' || node.type === 'else_clause' ? [node] : undefined;
const caseBranch = { decision: (node: Node) => Number(!node.namedChildren.some(child => child.type === 'default')) } as const;

export const fortran: Grammar = {
  language: { id: 'fortran', label: 'Fortran', color: '#4d41b1', extensions: ['.f90', '.F90', '.f95', '.F95', '.f03', '.F03', '.f08', '.F08'], syntax: fortranSyntax },
  tool: { package: manifest.package, version: manifest.version },
  asset: new URL('../resources/tree-sitter.wasm', import.meta.url),
  name, recoverDeclarations: true,
  ignoredFields: { preproc_if: 'condition', preproc_elif: 'condition' },
  rules: {
    ...Object.fromEntries(routines.map(type => [type, { select: executableRoutine }])),
    module: moduleScope, submodule: moduleScope,
    derived_type_definition: { flow: 'class', body: node => node.namedChildren },
    if_statement: { flow: 'if', decision: true, alternativeBranches: alternative },
    elseif_clause: { flow: 'elif', decision: true },
    else_clause: { flow: 'else' },
    arithmetic_if_statement: { decision: () => 2 }, conditional_expression: decision,
    do_loop: decision, implied_do_loop_expression: decision, forall_statement: decision,
    where_statement: decision,
    elsewhere_clause: { decision: node => Number(node.namedChildren.some(child => child.type === 'parenthesized_expression')) },
    select_case_statement: { flow: 'nest' }, select_rank_statement: { flow: 'nest' }, select_type_statement: { flow: 'nest' },
    case_statement: caseBranch, rank_statement: caseBranch, type_statement: caseBranch,
    keyword_statement: { select: node => {
      const keyword = node.firstChild?.type;
      if (keyword === 'return') return { exit: 'return' };
      if (keyword === 'goto' || keyword === 'go to') return { exit: 'label' };
    } },
  },
  logicalTypes: new Set(['logical_expression']), logicalOperators: new Set(['.and.', '.or.']),
  tokens: {
    candidates: new Set([...routines, 'assignment_statement', 'derived_type_definition', 'do_loop', 'if_statement',
      'module', 'submodule', 'select_case_statement', 'variable_declaration', 'where_statement', 'keyword_statement']),
    kinds: new Map([['identifier', 'identifier'], ['name', 'identifier'], ['type_name', 'identifier'],
      ['number_literal', 'number'], ['string_literal', 'string'], ['boolean_literal', 'boolean']]),
  },
};
