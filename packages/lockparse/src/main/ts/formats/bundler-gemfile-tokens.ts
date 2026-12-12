import { readLines } from './lines.js';

export interface Token {
  readonly kind: 'word' | 'text' | 'symbol' | 'option' | 'punctuation';
  readonly value: string;
}

/**
 * Tried in order at each position. Each entry keeps the lexeme between `from` and `to`.
 * Double-quoted text that interpolates Ruby code (`#{`, `#@`, `#$`) matches nothing.
 */
const lexemes: readonly { kind?: Token['kind']; pattern: RegExp; from: number; to?: number }[] = [
  { pattern: /[ \t]+/y, from: 0 },
  { kind: 'punctuation', pattern: /[()[\],]/y, from: 0 },
  { kind: 'text', pattern: /"(?:[^"\\\r\n#]|#(?![@{$]))*"|'[^'\\\r\n]*'/y, from: 1, to: -1 },
  { kind: 'symbol', pattern: /:[A-Za-z_][A-Za-z0-9_]*[!?]?/y, from: 1 },
  { kind: 'option', pattern: /[A-Za-z_][A-Za-z0-9_]*:/y, from: 0, to: -1 },
  { kind: 'word', pattern: /[A-Za-z_][A-Za-z0-9_!?]*/y, from: 0 },
];
const closers = new Map([['(', ')'], ['[', ']']]);
const closing = new Set(closers.values());

export function unsupported(): Error {
  return new Error('Gemfile uses nonliteral declarations');
}

export function isToken(token: Token | undefined, kind: Token['kind'], value: string): boolean {
  return token?.kind === kind && token.value === value;
}

/** The tokens of each Gemfile statement; open brackets continue a statement on the next line. */
export function* statements(text: string): IterableIterator<readonly Token[]> {
  const collections: string[] = [];
  let tokens: Token[] = [];
  for (const { text: row } of readLines(text)) {
    tokens.push(...Array.from(tokenize(row), token => track(collections, token)));
    if (tokens.length && collections.length === 0 && tokens.at(-1)?.value !== ',') {
      yield tokens;
      tokens = [];
    }
  }
  if (tokens.length > 0) throw unsupported();
}

/** Records open brackets so a statement can continue on the next line. */
function track(collections: string[], token: Token): Token {
  if (token.kind !== 'punctuation') return token;
  const closer = closers.get(token.value);
  if (closer !== undefined) collections.push(closer);
  else if (closing.has(token.value) && collections.pop() !== token.value) throw unsupported();
  if (collections.length > 64) throw unsupported();
  return token;
}

function* tokenize(row: string): IterableIterator<Token> {
  for (let position = 0; position < row.length && row[position] !== '#';) {
    const [token, end] = lexeme(row, position);
    if (token !== undefined) yield token;
    position = end;
  }
}

function lexeme(row: string, position: number): [Token | undefined, number] {
  for (const { kind, pattern, from, to } of lexemes) {
    pattern.lastIndex = position;
    const match = pattern.exec(row)?.[0];
    if (match !== undefined) return [kind && { kind, value: match.slice(from, to) }, pattern.lastIndex];
  }
  throw unsupported();
}
