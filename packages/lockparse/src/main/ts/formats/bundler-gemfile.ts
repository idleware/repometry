import { readLines } from './lines.js';

interface Token {
  readonly kind: 'word' | 'text' | 'symbol' | 'option' | 'punctuation';
  readonly value: string;
}

type Literal = string | readonly string[] | boolean | null;
interface Arguments {
  readonly positional: Literal[];
  readonly options: Map<string, Literal>;
}

const words = /[A-Za-z_][A-Za-z0-9_!?]*/y;
const options = /[A-Za-z_][A-Za-z0-9_]*:/y;
const symbol = /:[A-Za-z_][A-Za-z0-9_]*[!?]?/y;
const strings = /"[^"\\\r\n]*"|'[^'\\\r\n]*'/y;
const punctuation = new Set(['(', ')', '[', ']', ',']);
const openBlocks = new Set(['group', 'source', 'platforms', 'platform', 'git', 'path']);
const leafStatements = new Set(['source', 'ruby', 'gemspec']);

export function literalGemGroups(text: string): ReadonlyMap<string, ReadonlySet<string>> {
  const blocks: { labels: string[]; platform: boolean }[] = [];
  const groups = new Map<string, Set<string>>();
  for (const row of statements(text)) {
    const first = row[0];
    if (first?.kind !== 'word') throw unsupported();
    if (first.value === 'end' && row.length === 1) {
      if (blocks.pop() === undefined) throw unsupported();
      continue;
    }
    const opener = row.at(-1);
    const opens = opener?.kind === 'word' && opener.value === 'do';
    const args = argumentsOf(row.slice(1, opens ? -1 : undefined));
    if (opens) {
      if (!openBlocks.has(first.value) || blocks.length === 64) throw unsupported();
      blocks.push({ labels: first.value === 'group' ? groupLabels(args.positional) : [],
        platform: first.value === 'platform' || first.value === 'platforms' });
    } else if (first.value === 'gem') {
      const name = args.positional[0];
      if (typeof name !== 'string' || !/^[A-Za-z0-9_.-]+$/.test(name)) throw unsupported();
      if (blocks.some(block => block.platform) || args.options.has('platform') || args.options.has('platforms')) continue;
      const originalGroups = args.options.get('groups') || args.options.get('group');
      const literals = groupLabels(originalGroups === undefined || originalGroups === null ? []
        : Array.isArray(originalGroups) ? originalGroups : [originalGroups]);
      const declared = [...blocks.flatMap(block => block.labels), ...literals];
      const known = groups.get(name) ?? new Set<string>();
      for (const label of declared.length ? declared : ['default']) known.add(label);
      groups.set(name, known);
    } else if (!leafStatements.has(first.value)) throw unsupported();
  }
  if (blocks.length > 0) throw unsupported();
  return groups;
}

function groupLabels(values: readonly Literal[]): string[] {
  return values.map(value => {
    if (typeof value !== 'string' || value === '') throw unsupported();
    return value;
  });
}

function unsupported(): Error {
  return new Error('Gemfile uses nonliteral declarations');
}

function* statements(text: string): IterableIterator<readonly Token[]> {
  const collections: string[] = [];
  let tokens: Token[] = [];
  for (const { text: row } of readLines(text)) {
    for (const token of tokenize(row)) {
      if (token.kind === 'punctuation') trackCollections(collections, token.value);
      tokens.push(token);
    }
    if (tokens.length && collections.length === 0 && tokens.at(-1)?.value !== ',') {
      yield tokens;
      tokens = [];
    }
  }
  if (tokens.length > 0) throw unsupported();
}

function trackCollections(collections: string[], char: string): void {
  if (char === '(' || char === '[') {
    collections.push(char === '(' ? ')' : ']');
    if (collections.length > 64) throw unsupported();
  } else if ((char === ')' || char === ']') && collections.pop() !== char) throw unsupported();
}

function* tokenize(row: string): IterableIterator<Token> {
  for (let position = 0; position < row.length;) {
    const char = row[position]!;
    if (char === ' ' || char === '\t') {
      position++;
    } else if (char === '#') {
      return;
    } else if (punctuation.has(char)) {
      yield { kind: 'punctuation', value: char };
      position++;
    } else {
      const [token, end] = literalToken(row, position, char);
      yield token;
      position = end;
    }
  }
}

function literalToken(row: string, position: number, character: string): [Token, number] {
  if (character === '"' || character === "'") {
    const [value, end] = matchAt(strings, row, position);
    const content = value.slice(1, -1);
    if (character === '"' && /#[@{$]/.test(content)) throw unsupported();
    return [{ kind: 'text', value: content }, end];
  }
  if (character === ':') {
    const [value, end] = matchAt(symbol, row, position);
    return [{ kind: 'symbol', value: value.slice(1) }, end];
  }
  options.lastIndex = position;
  const option = options.exec(row);
  if (option) return [{ kind: 'option', value: option[0].slice(0, -1) }, options.lastIndex];
  const [value, end] = matchAt(words, row, position);
  return [{ kind: 'word', value }, end];
}

function matchAt(pattern: RegExp, row: string, position: number): [string, number] {
  pattern.lastIndex = position;
  const result = pattern.exec(row);
  if (result === null) throw unsupported();
  return [result[0], pattern.lastIndex];
}

function argumentsOf(input: readonly Token[]): Arguments {
  let tokens = input;
  if (input[0]?.value === '(') {
    if (input.at(-1)?.value !== ')') throw unsupported();
    tokens = input.slice(1, -1);
  }
  const positional: Literal[] = [];
  const options = new Map<string, Literal>();
  for (let index = 0; index < tokens.length;) {
    const token = tokens[index]!;
    const named = token.kind === 'option';
    const [literal, end] = argument(tokens, named ? index + 1 : index);
    index = end;
    if (named) options.set(token.value, literal);
    else positional.push(literal);
    if (index < tokens.length) {
      if (tokens[index]?.value !== ',') throw unsupported();
      index++;
    }
  }
  return { positional, options };
}

function argument(tokens: readonly Token[], index: number): [Literal, number] {
  const token = tokens[index];
  if (token?.kind === 'text' || token?.kind === 'symbol') return [token.value, index + 1];
  if (token?.kind === 'word') {
    if (token.value === 'true' || token.value === 'false') return [token.value === 'true', index + 1];
    if (token.value === 'nil') return [null, index + 1];
  }
  if (token?.value === '[') return array(tokens, index);
  throw unsupported();
}

function array(tokens: readonly Token[], start: number): [readonly string[], number] {
  const result: string[] = [];
  for (let index = start + 1; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (token.kind === 'punctuation' && token.value === ']') return [result, index + 1];
    if ((index - start) % 2) {
      if (token.kind !== 'text' && token.kind !== 'symbol') throw unsupported();
      result.push(token.value);
    } else if (token.kind !== 'punctuation' || token.value !== ',') {
      throw unsupported();
    }
  }
  throw unsupported();
}
