import type { LanguageConfig as Grammar } from '@repometry/tree-sitter';
import manifest from '../resources/grammar.json' with { type: 'json' };

const powershellSyntax: NonNullable<Grammar['language']['syntax']> = {
  lineComments: ['#'],
  blockComments: [['<#', '#>']],
  strings: [
    { quote: '"', doubleEnd: true },
    { quote: "'", raw: true, doubleEnd: true },
    { quote: '@"', end: '"@', multiline: true },
    { quote: "@'", end: "'@", multiline: true, raw: true },
  ],
  keywords: ['begin', 'break', 'catch', 'class', 'continue', 'data', 'do', 'else', 'elseif', 'end', 'enum', 'exit',
    'filter', 'finally', 'for', 'foreach', 'function', 'if', 'in', 'param', 'process', 'return', 'switch',
    'throw', 'trap', 'try', 'until', 'using', 'while', 'workflow'],
};

type Node = Parameters<NonNullable<Grammar['name']>>[0];

function child(node: Node, type: string): Node | undefined {
  return node.namedChildren.find(item => item.type === type);
}

function name(node: Node): string | undefined {
  return child(node, node.type === 'function_statement' ? 'function_name' : 'simple_name')?.text;
}

function scriptBlock(node: Node): readonly Node[] {
  return node.namedChildren.filter(item => item.type === 'script_block');
}

function functionParameters(node: Node): number {
  const block = child(node, 'script_block');
  const declaration = child(node, 'function_parameter_declaration') ?? (block && child(block, 'param_block'));
  const parameters = declaration && child(declaration, 'parameter_list');
  return parameters?.namedChildren.filter(item => item.type === 'script_parameter').length ?? 0;
}

const decision = { flow: 'nest', decision: true } as const;

export const powershell: Grammar = {
  language: { id: 'powershell', label: 'PowerShell', color: '#012456', extensions: ['.ps1', '.psm1', '.psd1'], syntax: powershellSyntax },
  tool: { package: manifest.package, version: manifest.version },
  asset: new URL('../resources/tree-sitter.wasm', import.meta.url),
  decode(bytes) {
    const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le'
      : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8';
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  },
  lineBreaks: /\r\n|[\r\n]/g,
  name,
  recoverDeclarations: true,
  rules: {
    function_statement: { flow: 'function', body: scriptBlock, parameters: functionParameters },
    class_method_definition: { flow: 'function', body: scriptBlock,
      parameters: node => child(node, 'class_method_parameter_list')?.namedChildCount ?? 0 },
    class_statement: { flow: 'class', body: node => node.namedChildren.filter(item =>
      item.type === 'class_property_definition' || item.type === 'class_method_definition') },
    if_statement: { flow: 'if', decision: true, alternativeBranches: node =>
      node.type === 'elseif_clauses' ? node.namedChildren : node.type === 'else_clause' ? [node] : undefined },
    elseif_clause: { flow: 'if', decision: true },
    else_clause: { flow: 'else' },
    switch_statement: { flow: 'nest' },
    switch_clause: { decision: node => Number(child(node, 'switch_clause_condition')?.text.toLowerCase() !== 'default') },
    foreach_statement: decision,
    for_statement: decision,
    while_statement: decision,
    do_statement: decision,
    catch_clause: decision,
    flow_control_statement: { select: node => node.firstChild?.type === 'return' ? { exit: 'return' } : undefined },
  },
  logicalTypes: new Set(['logical_expression', 'logical_argument_expression']),
  logicalOperators: new Set(['-and', '-or', '-xor']),
  tokens: {
    candidates: new Set(['function_statement', 'class_method_definition', 'class_statement', 'statement_block',
      'if_statement', 'switch_statement', 'switch_clause', 'foreach_statement', 'for_statement', 'while_statement',
      'do_statement', 'try_statement', 'catch_clause', 'flow_control_statement', 'assignment_expression', 'pipeline']),
    kinds: new Map([['variable', 'identifier'], ['simple_name', 'identifier'], ['function_name', 'identifier'],
      ['string_literal', 'string'], ['integer_literal', 'number'], ['real_literal', 'number']]),
  },
};
