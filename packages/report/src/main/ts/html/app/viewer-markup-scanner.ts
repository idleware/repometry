// The viewer's own scanner for HTML, Vue and Svelte files: HTML Living Standard §13.1 and §13.2.5, comments, tags,
// attributes and character references. Script and style bodies take the syntax the inspection declares for
// JavaScript, TypeScript or the style language.
import { ahead, closeWith, isQuote, jsonTokenizer, lineTokenizer, takeMatch, upTo, whitespace } from './viewer-data-scanners.js';
import type { Reader, Tokenize } from './viewer-data-scanners.js';
import { syntaxById } from './viewer-languages.js';
import { tokenizer } from './viewer-tokenizer.js';

const markupTagName = /<\/?[A-Za-z][\w:.-]*/y;
const markupDeclaration = /<![A-Za-z]+/y;
const markupEntity = /&(?:#\d+|#[xX][\da-fA-F]+|[A-Za-z][A-Za-z\d]*);/y;
const markupText = /[^<&]+/y;
const markupAttribute = /[^ \t"'>/=]+/y;
const markupUnquoted = /[^ \t>]+/y;
const embeddingTags = new Set(['script', 'style']);
const jsonScriptType = /(?:^|[/+])json$|^importmap$/;
const scriptTypes = new Set(['', 'module', 'text/javascript', 'application/javascript', 'text/ecmascript',
  'application/ecmascript', 'text/babel', 'text/jsx']);
/** A script's language by its `lang` attribute, JavaScript where it has none. */
const scriptLanguages = new Map<string | undefined, string>([[undefined, 'javascript'], ['js', 'javascript'],
  ['javascript', 'javascript'], ['jsx', 'javascript'], ['ts', 'typescript'], ['typescript', 'typescript'], ['tsx', 'typescript']]);

interface MarkupTag {
  readonly name: string;
  readonly closing: boolean;
  readonly attributes: Map<string, string>;
  attribute?: string;
}

/** Where the scan stands: in text, a tag or a comment, and in a script or style body, carried from line to line. */
interface MarkupState {
  mode: 'text' | 'tag' | 'comment';
  tag: MarkupTag | undefined;
  awaitingValue: boolean;
  openQuote: string | undefined;
  embedded: { readonly end: string; readonly tokenize: Tokenize } | undefined;
}

/** How a script or style body is coloured: by its declared language's syntax, JSON by the JSON scanner, else plain. */
function embeddedTokenizer({ name, attributes }: MarkupTag): Tokenize {
  const lang = attributes.get('lang')?.toLowerCase();
  if (name === 'style') return tokenizer(syntaxById(lang ?? 'css'));
  const type = attributes.get('type')?.toLowerCase().trim() ?? '';
  if (jsonScriptType.test(type)) return jsonTokenizer();
  const id = scriptTypes.has(type) ? scriptLanguages.get(lang) : undefined;
  return tokenizer(id === undefined ? undefined : syntaxById(id));
}

export function markupTokenizer(): Tokenize {
  const state: MarkupState = { mode: 'text', tag: undefined, awaitingValue: false, openQuote: undefined, embedded: undefined };
  return lineTokenizer(reader => {
    while (reader.at < reader.line.length) {
      if (state.embedded) inEmbedded(reader, state, state.embedded);
      else if (state.mode === 'text') inText(reader, state);
      else if (state.mode === 'tag') inTag(reader, state);
      else if (closeWith(reader, '-->', 'c')) state.mode = 'text';
    }
  });
}

/** A script or style body up to its closing tag, by the body's own tokenizer. */
function inEmbedded(reader: Reader, state: MarkupState, embedded: NonNullable<MarkupState['embedded']>): void {
  const { line } = reader;
  const found = line.toLowerCase().indexOf(embedded.end, reader.at);
  const stop = found < 0 ? line.length : found;
  if (stop > reader.at) for (const [kind, value] of embedded.tokenize(line.slice(reader.at, stop))) reader.emit(kind, value);
  reader.at = stop;
  if (found >= 0) state.embedded = undefined;
}

function inText(reader: Reader, state: MarkupState): void {
  const { line } = reader;
  if (line.startsWith('<!--', reader.at)) state.mode = closeWith(reader, '-->', 'c', reader.at + 4) ? 'text' : 'comment';
  else if (!openTag(reader, state) && !takeMatch(reader, markupEntity, 'n') && !takeMatch(reader, markupText, '')) {
    upTo(reader, '', reader.at + 1);
  }
}

/** Takes a start tag's, end tag's or declaration's name, and says whether one opened. */
function openTag(reader: Reader, state: MarkupState): boolean {
  const opened = ahead(reader, markupTagName) ?? ahead(reader, markupDeclaration);
  if (!opened) return false;
  const closing = opened.startsWith('</');
  const marker = closing || opened.startsWith('<!') ? 2 : 1;
  upTo(reader, '', reader.at + marker);
  upTo(reader, 'k', reader.at + opened.length - marker);
  state.tag = { name: opened.slice(marker).toLowerCase(), closing, attributes: new Map() };
  state.mode = 'tag';
  state.awaitingValue = false;
  return true;
}

function inTag(reader: Reader, state: MarkupState): void {
  const { line } = reader;
  const current = line[reader.at]!;
  if (state.openQuote !== undefined) return attributeValue(reader, state, state.openQuote);
  if (takeMatch(reader, whitespace, '')) return;
  if (current === '>' || line.startsWith('/>', reader.at)) tagEnd(reader, state, current === '>');
  else if (state.awaitingValue) valueStart(reader, state, current);
  else if (current === '=') {
    state.awaitingValue = true;
    upTo(reader, '', reader.at + 1);
  } else if (!attributeName(reader, state.tag)) upTo(reader, '', reader.at + 1);
}

/** The end of a tag; after a script or style start tag, its body follows. */
function tagEnd(reader: Reader, state: MarkupState, closed: boolean): void {
  const { tag } = state;
  upTo(reader, '', reader.at + (closed ? 1 : 2));
  state.mode = 'text';
  if (closed && tag && !tag.closing && embeddingTags.has(tag.name)) {
    state.embedded = { end: '</' + tag.name, tokenize: embeddedTokenizer(tag) };
  }
}

function attributeName(reader: Reader, tag: MarkupTag | undefined): boolean {
  const name = ahead(reader, markupAttribute);
  if (!name) return false;
  if (tag) tag.attribute = name.toLowerCase();
  upTo(reader, 'p', reader.at + name.length);
  return true;
}

/** An attribute's value after its equals sign: quoted, a Svelte or JSX expression, or unquoted. */
function valueStart(reader: Reader, state: MarkupState, current: string): void {
  state.awaitingValue = false;
  if (isQuote(current)) {
    upTo(reader, 's', reader.at + 1);
    attributeValue(reader, state, current);
  } else if (current === '{') upTo(reader, '', expressionEnd(reader.line, reader.at));
  else unquotedValue(reader, state.tag);
}

function unquotedValue(reader: Reader, tag: MarkupTag | undefined): void {
  const found = ahead(reader, markupUnquoted) ?? '';
  if (tag?.attribute !== undefined) tag.attributes.set(tag.attribute, found);
  upTo(reader, 's', reader.at + found.length);
}

/** Where an expression that opens at `at` ends: after its closing brace, or at the line's end. It stays plain. */
function expressionEnd(line: string, at: number): number {
  let depth = 0;
  let end = at;
  for (; end < line.length; end++) if (line[end] === '{') depth++; else if (line[end] === '}' && --depth === 0) break;
  return Math.min(end + 1, line.length);
}

/** A quoted value from where the reader stands to its closing quote, or to the line's end, where it stays open. */
function attributeValue(reader: Reader, state: MarkupState, quote: string): void {
  const { line, at } = reader;
  const close = line.indexOf(quote, at);
  const end = close < 0 ? line.length : close;
  const { tag } = state;
  if (tag?.attribute !== undefined) {
    const earlier = state.openQuote === undefined ? '' : tag.attributes.get(tag.attribute) ?? '';
    tag.attributes.set(tag.attribute, earlier + line.slice(at, end));
  }
  state.openQuote = close < 0 ? quote : undefined;
  upTo(reader, 's', close < 0 ? end : end + 1);
}
