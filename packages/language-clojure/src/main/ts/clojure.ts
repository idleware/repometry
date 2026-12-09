import type { LanguageConfig as Grammar } from '@repometry/tree-sitter';
import manifest from '../resources/grammar.json' with { type: 'json' };

const clojureSyntax: NonNullable<Grammar['language']['syntax']> = {
  lineComments: [';'],
  strings: [{ quote: '#"', end: '"', multiline: true }, { quote: '"', multiline: true }],
  keywords: ['and', 'case', 'catch', 'cond', 'def', 'defmacro', 'defmethod', 'defmulti', 'defn', 'defprotocol',
    'defrecord', 'deftype', 'do', 'doseq', 'dotimes', 'false', 'finally', 'fn', 'for', 'if', 'let', 'loop',
    'new', 'nil', 'ns', 'or', 'quote', 'recur', 'set', 'throw', 'true', 'try', 'var', 'when'],
};

type Node = Parameters<NonNullable<Grammar['name']>>[0];
type NodeRule = NonNullable<Grammar['rules']>[string];

const definitions = new Set(['defn', 'defn-', 'defmacro', 'defmethod', 'fn', 'fn*']);
const types = new Set(['defrecord', 'deftype']);
const implementationForms = new Set([...types, 'reify', 'extend-type', 'extend-protocol']);
const decisions = new Set(['if', 'if-not', 'if-let', 'if-some', 'when', 'when-not', 'when-let', 'when-first',
  'when-some', 'doseq', 'dotimes', 'for', 'while', 'catch']);

function values(node: Node): Node[] {
  return node.childrenForFieldName('value');
}

function symbol(node: Node | undefined): string | undefined {
  return node?.type === 'sym_lit' ? node.childForFieldName('name')?.text : undefined;
}

function operator(node: Node | null): string | undefined {
  if (node?.type !== 'list_lit' && node?.type !== 'anon_fn_lit') return;
  const candidate = node.childForFieldName('value');
  if (!candidate) return;
  const namespace = candidate.childForFieldName('namespace')?.text;
  return !namespace || namespace === 'clojure.core' || namespace === 'cljs.core' ? symbol(candidate) : undefined;
}

function argumentsOf(node: Node): Node | undefined {
  const args = values(node);
  const op = operator(node);
  if (!op) return args[0]?.type === 'vec_lit' ? args[0] : undefined;
  if (op === 'defmethod') return args[3]?.type === 'vec_lit' ? args[3] : undefined;
  if (!definitions.has(op)) return args[1]?.type === 'vec_lit' ? args[1] : undefined;
  // Docstrings and attribute maps can precede a top-level arity vector.
  return args.find(value => value.type === 'vec_lit');
}

function classBody(node: Node): readonly Node[] {
  return values(node).slice(3);
}

function name(node: Node): string | undefined {
  if (node.type === 'anon_fn_lit') return;
  const op = operator(node);
  const list = values(node);
  if (op && (definitions.has(op) || types.has(op))) {
    return symbol(list[1]) ?? (node.parent && operator(node.parent) === 'def' ? symbol(values(node.parent)[1]) : undefined);
  }
  const parentOp = operator(node.parent);
  if (parentOp && definitions.has(parentOp) && node.parent) return name(node.parent);
  return symbol(list[0]);
}

const functionRule = { flow: 'function', requiresBody: true,
  body: (node: Node) => {
    const vector = argumentsOf(node);
    const list = values(node);
    const index = list.findIndex(child => child.id === vector?.id);
    return index === -1 ? [] : list.slice(index + 1);
  },
  parameters: (node: Node) => {
    const vector = argumentsOf(node);
    return vector ? values(vector).filter(child => symbol(child) !== '&').length : 0;
  } } as const;

function listRule(node: Node): NodeRule | undefined {
  const op = operator(node);
  const parentOp = operator(node.parent);
  const arity = node.childForFieldName('value')?.type === 'vec_lit' && parentOp !== undefined && definitions.has(parentOp);
  const method = op !== undefined && parentOp !== undefined && implementationForms.has(parentOp);
  if ((arity || method || op && definitions.has(op)) && argumentsOf(node)) return functionRule;
  if (op && types.has(op)) return { flow: 'class', body: classBody };
  return controlRule(op);
}

function controlRule(op: string | undefined): NodeRule | undefined {
  if (op && decisions.has(op)) return { flow: 'nest', decision: true };
  if (op === 'and' || op === 'or') return { decision: item => Math.max(0, values(item).length - 2) };
  if (op === 'cond') return { flow: 'nest', decision: item =>
    values(item).slice(1).filter((value, index) => index % 2 === 0 && value.text !== ':else').length };
  if (op === 'case') return { flow: 'nest', decision: item => Math.max(0, Math.floor((values(item).length - 2) / 2)) };
}

function anonymousDecisions(node: Node): number {
  const decision = controlRule(operator(node))?.decision;
  return decision === true ? 1 : decision?.(node) ?? 0;
}

function anonymousParameters(node: Node): number {
  const stack = values(node);
  let fixed = 0;
  let variadic = false;
  while (stack.length) {
    const child = stack.pop()!;
    const item = symbol(child);
    if (item === '%&') variadic = true;
    else if (item === '%') fixed = Math.max(fixed, 1);
    else if (item && /^%[1-9]\d*$/.test(item)) fixed = Math.max(fixed, Number(item.slice(1)));
    else if (child.type !== 'anon_fn_lit') for (const nested of values(child)) stack.push(nested);
  }
  return Number.isSafeInteger(fixed + Number(variadic)) ? fixed + Number(variadic) : 0;
}

export const clojure: Grammar = {
  classes: true,
  language: { id: 'clojure', label: 'Clojure', color: '#db5855', extensions: ['.clj', '.cljs', '.cljc'], syntax: clojureSyntax },
  tool: { package: manifest.package, version: manifest.version },
  asset: new URL('../resources/tree-sitter.wasm', import.meta.url),
  lineBreaks: /\r\n|[\r\n]/g,
  name,
  recoverDeclarations: true,
  rules: {
    list_lit: { select: listRule },
    anon_fn_lit: { flow: 'function', body: values, parameters: anonymousParameters, decision: anonymousDecisions },
  },
  ignoredFields: { dis_expr: 'value', quoting_lit: 'value', syn_quoting_lit: 'value' },
  parens: new Set(),
  tokens: {
    candidates: new Set(['list_lit', 'vec_lit', 'map_lit', 'anon_fn_lit']),
    kinds: new Map([['sym_lit', 'identifier'], ['kwd_lit', 'identifier'], ['str_lit', 'string'],
      ['regex_lit', 'string'], ['char_lit', 'character'], ['num_lit', 'number']]),
  },
};
