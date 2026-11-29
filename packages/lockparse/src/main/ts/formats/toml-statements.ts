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
    const char = text[position]!;
    if (char === '\n') {
      if (opened.length === 0 && tokens.length > 0) {
        yield { tokens, line: start, endLine: line };
        tokens = [];
      }
      line++;
      position++;
    } else if (whitespace.test(char)) {
      position++;
    } else if (char === '#') {
      const end = text.indexOf('\n', position);
      position = end < 0 ? text.length : end;
    } else {
      if (tokens.length === 0) start = line;
      const [token, end] = readToken(text, position);
      if (token.kind === 'symbol') trackCollections(opened, token.value);
      if (token.kind === 'text') line += lineFeeds(text, position, end);
      tokens.push(token);
      position = end;
    }
  }
  if (opened.length > 0) throw new Error('Unclosed TOML collection');
  if (tokens.length > 0) yield { tokens, line: start, endLine: line };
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

function readToken(text: string, position: number): [TomlToken, number] {
  const char = text[position]!;
  if (symbols.has(char)) return [{ kind: 'symbol', value: char }, position + 1];
  if (char === '"' || char === "'") return readString(text, position, char);
  bare.lastIndex = position;
  const found = bare.exec(text);
  if (found === null) throw new Error('Invalid TOML token');
  return [{ kind: 'bare', value: found[0] }, bare.lastIndex];
}

function readString(text: string, start: number, quote: string): [TomlToken, number] {
  const triple = quote.repeat(3);
  const multiline = text.startsWith(triple, start);
  const period = multiline ? triple : quote;
  const content = start + period.length;
  let position = content;
  while (position < text.length) {
    if (text.startsWith(period, position)) {
      const end = multiline ? endOfQuotes(text, position + 3, quote) : position + 1;
      const value = text.slice(content, end - period.length);
      const trimmed = multiline ? value.replace(/^\r?\n/, '') : value;
      return [{ kind: 'text', value: quote === '"' ? basicString(trimmed, multiline) : trimmed }, end];
    }
    const char = text[position]!;
    if (!multiline && (char === '\n' || char === '\r')) break;
    position += quote === '"' && char === '\\' ? 2 : 1;
  }
  throw new Error('Unterminated TOML string');
}

function endOfQuotes(text: string, start: number, quote: string): number {
  let end = start;
  while (text[end] === quote && end < start + 2) end++;
  return end;
}

const escapes = new Map([['b', '\b'], ['t', '\t'], ['n', '\n'], ['f', '\f'], ['r', '\r'], ['"', '"'], ['\\', '\\']]);

function basicString(raw: string, multiline: boolean): string {
  return raw.replace(/\\(?:([ \t]*\r?\n[ \t\r\n]*)|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|([\s\S]))/g,
    (_match, joined: string | undefined, short: string | undefined, long: string | undefined, escaped: string | undefined) => {
      if (joined !== undefined && multiline) return '';
      const code = short ?? long;
      if (code !== undefined) return codePoint(code);
      const value = escapes.get(escaped!);
      if (value === undefined) throw new Error('Invalid TOML escape');
      return value;
    });
}

function codePoint(hex: string): string {
  const code = Number.parseInt(hex, 16);
  if (code >= 0xd800 && code <= 0xdfff) throw new Error('Invalid TOML Unicode escape');
  return String.fromCodePoint(code);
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
