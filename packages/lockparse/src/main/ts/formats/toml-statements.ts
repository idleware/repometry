import { readString } from './toml-strings.js';

export interface TomlToken {
  readonly kind: 'text' | 'bare' | 'symbol';
  readonly value: string;
}

const whitespace = /[ \t\r]/;
const symbols = new Set(['[', ']', '{', '}', '.', '=', ',']);
const bare = /[^ \t\r\n[\]{}.=,'"#]+/y;
const maxDepth = 64;

export interface TomlStatement {
  readonly tokens: readonly TomlToken[];
  readonly line: number;
  readonly endLine: number;
}

export function* tomlStatements(text: string): IterableIterator<readonly TomlToken[]> {
  for (const { tokens } of tomlRecords(text)) yield tokens;
}

export function* tomlRecords(text: string): IterableIterator<TomlStatement> {
  let tokens: TomlToken[] = [];
  let line = 1;
  let start = 1;
  const opened: string[] = [];
  for (let position = 0; position < text.length;) {
    if (text[position] === '\n') {
      if (opened.length === 0 && tokens.length > 0) {
        yield { tokens, line: start, endLine: line };
        tokens = [];
      }
      line++;
      position++;
      continue;
    }
    const next = skipBlank(text, position);
    if (next > position) {
      position = next;
      continue;
    }
    if (tokens.length === 0) start = line;
    const [token, end] = readToken(text, position, opened);
    if (token.kind === 'text') line += lineFeeds(text, position, end);
    tokens.push(token);
    position = end;
  }
  if (opened.length > 0) throw new Error('Unclosed TOML collection');
  if (tokens.length > 0) yield { tokens, line: start, endLine: line };
}

/** The position past the blank or the comment at `position`; `position` itself at a token. */
function skipBlank(text: string, position: number): number {
  const char = text[position]!;
  if (whitespace.test(char)) return position + 1;
  if (char !== '#') return position;
  const end = text.indexOf('\n', position);
  return end < 0 ? text.length : end;
}

function lineFeeds(text: string, start: number, end: number): number {
  let count = 0;
  for (let offset = start; offset < end; offset++) if (text[offset] === '\n') count++;
  return count;
}

function trackCollections(opened: string[], char: string): void {
  if (char === '[' || char === '{') {
    opened.push(char === '[' ? ']' : '}');
    if (opened.length > maxDepth) throw new Error('TOML collection nesting is too deep');
  } else if ((char === ']' || char === '}') && opened.pop() !== char) {
    throw new Error('Unexpected TOML collection terminator');
  }
}

function readToken(text: string, position: number, opened: string[]): [TomlToken, number] {
  const char = text[position]!;
  if (symbols.has(char)) {
    trackCollections(opened, char);
    return [{ kind: 'symbol', value: char }, position + 1];
  }
  if (char === '"' || char === "'") return readString(text, position, char);
  bare.lastIndex = position;
  const found = bare.exec(text);
  if (found === null) throw new Error('Invalid TOML token');
  return [{ kind: 'bare', value: found[0] }, bare.lastIndex];
}

export function isSymbol(token: TomlToken | undefined, value: string): boolean {
  return token?.kind === 'symbol' && token.value === value;
}

export function tomlKey(tokens: readonly TomlToken[]): string[] {
  if (tokens.length === 0 || tokens.length > maxDepth * 2 - 1) throw new Error('Invalid TOML key length');
  const path: string[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const { kind, value } = tokens[index]!;
    if (index % 2 === 0) {
      if (kind !== 'text' && (kind !== 'bare' || !/^[\w-]+$/.test(value))) throw new Error('Invalid TOML key');
      path.push(value);
    } else if (kind !== 'symbol' || value !== '.') throw new Error('Invalid TOML key separator');
  }
  if (tokens.length % 2 === 0) throw new Error('Incomplete TOML key');
  return path;
}
