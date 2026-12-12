// The line reader the viewer's own format scanners share, and its scanners for JSON and TOML.
import type { Run, TokenKind } from './viewer-tokenizer.js';

export type Tokenize = (line: string) => Run[];

/** One line being scanned: where the scan stands and where its runs go. */
export interface Reader {
  readonly line: string;
  at: number;
  emit(kind: TokenKind, value: string): void;
}

/** A tokenizer from a line scanner; neighbouring runs of one kind join into one. */
export function lineTokenizer(scan: (reader: Reader) => void): Tokenize {
  return line => {
    const result: Run[] = [];
    scan({ line, at: 0, emit(kind, value) {
      if (!value) return;
      const last = result.at(-1);
      if (last?.[0] === kind) last[1] += value;
      else result.push([kind, value]);
    } });
    return result;
  };
}

/** Takes the text up to `stop` as one run. */
export function upTo(reader: Reader, kind: TokenKind, stop: number): void {
  reader.emit(kind, reader.line.slice(reader.at, stop));
  reader.at = stop;
}

/** What a sticky expression matches where the reader stands. */
export function ahead(reader: Reader, pattern: RegExp): string | undefined {
  pattern.lastIndex = reader.at;
  return pattern.exec(reader.line)?.[0];
}

/** Takes what a sticky expression matches as one run, and says whether it matched. */
export function takeMatch(reader: Reader, pattern: RegExp, kind: TokenKind): boolean {
  const found = ahead(reader, pattern);
  if (!found) return false;
  upTo(reader, kind, reader.at + found.length);
  return true;
}

/** Takes a word a sticky expression matches, coloured as `kindOf` says, and says whether one matched. */
function takeWord(reader: Reader, pattern: RegExp, kindOf: (word: string) => TokenKind): boolean {
  const word = ahead(reader, pattern);
  if (!word) return false;
  upTo(reader, kindOf(word), reader.at + word.length);
  return true;
}

/** Takes a comment or other run up to and with its end marker, or to the line's end; says whether it closed. */
export function closeWith(reader: Reader, end: string, kind: TokenKind, from = reader.at): boolean {
  const found = reader.line.indexOf(end, from);
  upTo(reader, kind, found < 0 ? reader.line.length : found + end.length);
  return found >= 0;
}

/** Where a quoted run that opens at `at` ends: after its closing quote, or -1 where the line has none. */
export function quoteEnd(line: string, at: number, escapes: boolean): number {
  const quote = line[at]!;
  for (let index = at + 1; index < line.length; index++) {
    if (escapes && line[index] === '\\') index++;
    else if (line[index] === quote) return index + 1;
  }
  return -1;
}

export const whitespace = /[ \t]+/y;
export const isQuote = (value: string) => value === '"' || value === "'";

// RFC 8259 §§2, 4, 6 and 7. JSONC comments too, as in tsconfig files and bun.lock.
const jsonNumber = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const jsonWord = /[A-Za-z_$][\w$]*/y;
const jsonPlain = /[^"/\-\dA-Za-z_$]+/y;
const jsonMember = /[ \t]*:/y;

function jsonWordKind(word: string): TokenKind {
  switch (word) {
    case 'true': case 'false': case 'null': return 'k';
    default: return '';
  }
}

export function jsonTokenizer(): Tokenize {
  let comment = false;
  return lineTokenizer(reader => {
    while (reader.at < reader.line.length) comment = comment ? !closeWith(reader, '*/', 'c') : jsonToken(reader);
  });
}

/** Takes one JSON token, and says whether it opens a block comment that the line leaves open. */
function jsonToken(reader: Reader): boolean {
  const { line, at } = reader;
  if (line.startsWith('/*', at)) return !closeWith(reader, '*/', 'c', at + 2);
  if (line.startsWith('//', at)) upTo(reader, 'c', line.length);
  else if (line[at] === '"') jsonString(reader);
  else if (!takeMatch(reader, jsonNumber, 'n') && !takeWord(reader, jsonWord, jsonWordKind)
    && !takeMatch(reader, jsonPlain, '')) upTo(reader, '', at + 1);
  return false;
}

/** A string, as a member name where a colon follows it. */
function jsonString(reader: Reader): void {
  const end = quoteEnd(reader.line, reader.at, true);
  if (end < 0) return upTo(reader, 's', reader.line.length);
  jsonMember.lastIndex = end;
  upTo(reader, jsonMember.test(reader.line) ? 'p' : 's', end);
}

// TOML 1.0.0: comments, keys, tables, arrays of tables, strings, integers, floats, booleans and date-times.
const tomlKeyPart = /[A-Za-z\d_-]+|"(?:[^"\\]|\\.)*"|'[^']*'/y;
const tomlDot = /[ \t]*\.[ \t]*/y;
const tomlKey = /(?:[A-Za-z\d_-]+|"(?:[^"\\]|\\.)*"|'[^']*')(?:[ \t]*\.[ \t]*(?:[A-Za-z\d_-]+|"(?:[^"\\]|\\.)*"|'[^']*'))*[ \t]*=/y;
const tomlHeader = /\[\[?[ \t]*(?:[A-Za-z\d_-]+|"(?:[^"\\]|\\.)*"|'[^']*')(?:[ \t]*\.[ \t]*(?:[A-Za-z\d_-]+|"(?:[^"\\]|\\.)*"|'[^']*'))*[ \t]*\]\]?(?=[ \t]*(?:#|$))/y;
const tomlDate = /\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?(?:[Zz]|[+-]\d{2}:\d{2})?|\d{2}:\d{2}:\d{2}(?:\.\d+)?/y;
const tomlNumberStart = /[\d+-]/;
const tomlNumber = /[+-]?(?:0x[\da-fA-F_]+|0o[0-7_]+|0b[01_]+|inf|nan|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?[\d_]+)?)/y;
const tomlWord = /[A-Za-z_][\w-]*/y;
// A multi-line string closes at its first unescaped triple quote, with up to two quotes of content before it.
const tomlBasicEnd = /(?:[^"\\]|\\[^]|"(?!""))*"{3,5}/y;
const tomlLiteralEnd = /(?:[^']|'(?!''))*'{3,5}/y;

/** A multi-line string an earlier line left open, and within a line whether a key may come next and the open brackets. */
interface TomlState {
  open: string | undefined;
  keyAllowed: boolean;
  brackets: string[];
}

export function tomlTokenizer(): Tokenize {
  const state: TomlState = { open: undefined, keyAllowed: true, brackets: [] };
  return lineTokenizer(reader => {
    state.brackets = [];
    state.keyAllowed = state.open === undefined;
    if (state.open !== undefined) tomlMultiline(reader, state, state.open, 0);
    takeMatch(reader, whitespace, '');
    if (state.keyAllowed && takeMatch(reader, tomlHeader, 'k')) state.keyAllowed = false;
    while (reader.at < reader.line.length) tomlToken(reader, state);
  });
}

function tomlToken(reader: Reader, state: TomlState): void {
  const { line, at } = reader;
  const current = line[at]!;
  if (takeMatch(reader, whitespace, '')) return;
  if (state.keyAllowed && ahead(reader, tomlKey)) tomlDottedKey(reader, state);
  else if (current === '#') upTo(reader, 'c', line.length);
  else if (line.startsWith('"""', at) || line.startsWith("'''", at)) tomlMultiline(reader, state, line.slice(at, at + 3), at + 3);
  else if (isQuote(current)) upTo(reader, 's', tomlStringEnd(line, at, current));
  else if (!tomlValue(reader, current)) tomlPunctuation(reader, state, current);
}

function tomlDottedKey(reader: Reader, state: TomlState): void {
  do {
    takeMatch(reader, tomlKeyPart, 'p');
  } while (takeMatch(reader, tomlDot, ''));
  state.keyAllowed = false;
}

/** A multi-line string from `from` on, to its end or, left open, to the line's end. */
function tomlMultiline(reader: Reader, state: TomlState, quote: string, from: number): void {
  const pattern = quote === '"""' ? tomlBasicEnd : tomlLiteralEnd;
  pattern.lastIndex = from;
  const closed = pattern.test(reader.line);
  state.open = closed ? undefined : quote;
  upTo(reader, 's', closed ? pattern.lastIndex : reader.line.length);
}

function tomlStringEnd(line: string, at: number, quote: string): number {
  const end = quoteEnd(line, at, quote === '"');
  return end < 0 ? line.length : end;
}

function tomlWordKind(word: string): TokenKind {
  switch (word) {
    case 'true': case 'false': return 'k';
    case 'inf': case 'nan': return 'n';
    default: return '';
  }
}

/** Takes a date-time, number, boolean or other bare word, and says whether one was there. */
function tomlValue(reader: Reader, current: string): boolean {
  return takeMatch(reader, tomlDate, 'n') || tomlNumberStart.test(current) && takeMatch(reader, tomlNumber, 'n')
    || takeWord(reader, tomlWord, tomlWordKind);
}

/** Punctuation; a key may follow the opening brace of an inline table or a comma inside one. */
function tomlPunctuation(reader: Reader, state: TomlState, current: string): void {
  const { brackets } = state;
  switch (current) {
    case '{': case '[': brackets.push(current); break;
    case '}': case ']': brackets.pop();
  }
  state.keyAllowed = current === '{' || current === ',' && brackets.at(-1) === '{';
  upTo(reader, '', reader.at + 1);
}
