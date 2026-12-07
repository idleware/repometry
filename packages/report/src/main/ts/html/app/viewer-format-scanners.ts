// The viewer's own scanners for the formats it knows by language id: data and markup formats, shell scripts and the
// lockfiles written in a data format. They need no syntax data, so they colour exports made before any was recorded.
import { lockfileFormat, syntaxById } from './viewer-languages.js';
import { char, form, grammarOf, marked, scanLines, take, tokenizer } from './viewer-tokenizer.js';
import type { Cursor, Run, TokenKind } from './viewer-tokenizer.js';

type Tokenize = (line: string) => Run[];

/** One line being scanned: where the scan stands and where its runs go. */
interface Reader {
  readonly line: string;
  at: number;
  emit(kind: TokenKind, value: string): void;
}

/** A tokenizer from a line scanner; neighbouring runs of one kind join into one. */
function lineTokenizer(scan: (reader: Reader) => void): Tokenize {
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
function upTo(reader: Reader, kind: TokenKind, stop: number): void {
  reader.emit(kind, reader.line.slice(reader.at, stop));
  reader.at = stop;
}

/** What a sticky expression matches where the reader stands. */
function ahead(reader: Reader, pattern: RegExp): string | undefined {
  pattern.lastIndex = reader.at;
  return pattern.exec(reader.line)?.[0];
}

/** Takes what a sticky expression matches as one run, and says whether it matched. */
function takeMatch(reader: Reader, pattern: RegExp, kind: TokenKind): boolean {
  const found = ahead(reader, pattern);
  if (!found) return false;
  upTo(reader, kind, reader.at + found.length);
  return true;
}

/** Takes a comment or other run up to and with its end marker, or to the line's end; says whether it closed. */
function closeWith(reader: Reader, end: string, kind: TokenKind, from = reader.at): boolean {
  const found = reader.line.indexOf(end, from);
  upTo(reader, kind, found < 0 ? reader.line.length : found + end.length);
  return found >= 0;
}

/** Where a quoted run that opens at `at` ends: after its closing quote, or -1 where the line has none. */
function quoteEnd(line: string, at: number, escapes: boolean, doubled = false): number {
  const quote = line[at]!;
  for (let index = at + 1; index < line.length; index++) {
    if (escapes && line[index] === '\\') index++;
    else if (line[index] === quote) {
      if (!doubled || line[index + 1] !== quote) return index + 1;
      index++;
    }
  }
  return -1;
}

const whitespace = /[ \t]+/y;
const space = (value: string | undefined) => value === ' ' || value === '\t';

// RFC 8259 §§2, 4, 6 and 7. JSONC comments too, as in tsconfig files and bun.lock.
const jsonNumber = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const jsonWord = /[A-Za-z_$][\w$]*/y;
const jsonPlain = /[^"/\-\dA-Za-z_$]+/y;
const jsonMember = /[ \t]*:/y;

function jsonTokenizer(): Tokenize {
  let comment = false;
  return lineTokenizer(reader => {
    const { line } = reader;
    while (reader.at < line.length) {
      if (comment) comment = !closeWith(reader, '*/', 'c');
      else if (line.startsWith('//', reader.at)) upTo(reader, 'c', line.length);
      else if (line.startsWith('/*', reader.at)) comment = !closeWith(reader, '*/', 'c', reader.at + 2);
      else if (line[reader.at] === '"') {
        const end = quoteEnd(line, reader.at, true);
        jsonMember.lastIndex = end;
        upTo(reader, end > 0 && jsonMember.test(line) ? 'p' : 's', end < 0 ? line.length : end);
      } else if (takeMatch(reader, jsonNumber, 'n')) continue;
      else if (ahead(reader, jsonWord) !== undefined) {
        const word = ahead(reader, jsonWord)!;
        upTo(reader, word === 'true' || word === 'false' || word === 'null' ? 'k' : '', reader.at + word.length);
      } else if (!takeMatch(reader, jsonPlain, '')) upTo(reader, '', reader.at + 1);
    }
  });
}

// YAML 1.2.2 §§6.6, 6.8, 7.3, 8.1 and 8.2, and the core schema's literals in §10.3.2.
const yamlNumber = /^(?:[-+]?(?:\d[\d_]*(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?|0o[0-7]+|0x[\da-fA-F]+|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/;
const yamlLiteral = /^(?:true|True|TRUE|false|False|FALSE|null|Null|NULL|~)$/;
const yamlDocument = /(?:---|\.\.\.)(?=[ \t]|$)/y;
const yamlEntry = /[-?:](?=[ \t]|$)/y;
const yamlProperty = /[&*!][^ \t,[\]{}]*/y;
const yamlBlockHeader = /[|>][-+\d]*(?=[ \t]|$)/y;
const yamlKeyColon = /[ \t]*:(?=[ \t]|$)/y;
const yamlFlowColon = /[ \t]*:/y;
const flowIndicators = ',[]{}';

/** Where a mapping key that starts at `at` ends with its colon: the colon's index, or -1 where no key starts. */
function yamlKeyEnd(line: string, at: number): number {
  const first = line[at]!;
  if (first === '"' || first === "'") {
    const end = quoteEnd(line, at, first === '"', first === "'");
    if (end < 0) return -1;
    yamlKeyColon.lastIndex = end;
    const colon = yamlKeyColon.exec(line)?.[0];
    return colon === undefined ? -1 : end + colon.length - 1;
  }
  if ('[]{},#&*!|>%@`'.includes(first)) return -1;
  for (let index = at; index < line.length; index++) {
    if (line[index] === '#' && space(line[index - 1])) return -1;
    if (line[index] === ':' && (index + 1 === line.length || space(line[index + 1]))) return index;
  }
  return -1;
}

/** Where a plain scalar that starts at `at` ends, inside or outside a flow collection. */
function yamlPlainEnd(line: string, at: number, flow: boolean): number {
  let end = at;
  for (; end < line.length; end++) {
    const current = line[end]!;
    if (current === '#' && space(line[end - 1])) break;
    if (flow && flowIndicators.includes(current)) break;
    const next = line[end + 1];
    if (current === ':' && (next === undefined || space(next) || flow && flowIndicators.includes(next))) break;
  }
  return end;
}

function yamlTokenizer(): Tokenize {
  // The indentation a block scalar's lines must exceed while one is open, and a quoted scalar still open.
  let block: number | undefined;
  let quoted: string | undefined;

  function quotedScalar(reader: Reader, quote: string, from: number): boolean {
    const { line } = reader;
    const end = quoteEnd(quote + line.slice(from), 0, quote === '"', quote === "'");
    upTo(reader, 's', end < 0 ? line.length : from + end - 1);
    return end >= 0;
  }

  /** Scans a value: scalars, quoted scalars, properties, flow collections and a block scalar's header. */
  function value(reader: Reader, node: number): void {
    const { line } = reader;
    let flow = 0;
    while (reader.at < line.length) {
      const current = line[reader.at]!;
      if (takeMatch(reader, whitespace, '')) continue;
      if (current === '#' && (reader.at === 0 || space(line[reader.at - 1]))) {
        upTo(reader, 'c', line.length);
      } else if (current === '"' || current === "'") {
        const end = quoteEnd(line, reader.at, current === '"', current === "'");
        if (end < 0) {
          quoted = current;
          upTo(reader, 's', line.length);
        } else {
          yamlFlowColon.lastIndex = end;
          upTo(reader, flow && yamlFlowColon.test(line) ? 'p' : 's', end);
        }
      } else if (takeMatch(reader, yamlProperty, 'k')) {
        continue;
      } else if (!flow && ahead(reader, yamlBlockHeader)) {
        block = node;
        takeMatch(reader, yamlBlockHeader, '');
      } else if ('[{'.includes(current)) {
        flow++;
        upTo(reader, '', reader.at + 1);
      } else if (']}'.includes(current)) {
        flow = Math.max(0, flow - 1);
        upTo(reader, '', reader.at + 1);
      } else {
        const end = yamlPlainEnd(line, reader.at, flow > 0);
        if (end === reader.at) {
          upTo(reader, '', end + 1);
          continue;
        }
        const scalar = line.slice(reader.at, end).trimEnd();
        const kind = flow && line[end] === ':' ? 'p' : yamlNumber.test(scalar) ? 'n' : yamlLiteral.test(scalar) ? 'k' : '';
        upTo(reader, kind, reader.at + scalar.length);
      }
    }
  }

  return lineTokenizer(reader => {
    const { line } = reader;
    const indent = /^[ \t]*/.exec(line)![0].length;
    if (block !== undefined) {
      if (indent === line.length || indent > block) {
        upTo(reader, '', indent);
        upTo(reader, 's', line.length);
        return;
      }
      block = undefined;
    }
    if (quoted !== undefined) {
      const quote = quoted;
      quoted = undefined;
      if (!quotedScalar(reader, quote, 0)) {
        quoted = quote;
        return;
      }
      value(reader, indent);
      return;
    }
    upTo(reader, '', indent);
    if (indent === 0 && takeMatch(reader, yamlDocument, 'k')) return value(reader, 0);
    if (line[reader.at] === '#') return upTo(reader, 'c', line.length);
    let node = indent;
    while (ahead(reader, yamlEntry)) {
      node = reader.at;
      upTo(reader, '', reader.at + 1);
      takeMatch(reader, whitespace, '');
    }
    const colon = reader.at < line.length ? yamlKeyEnd(line, reader.at) : -1;
    if (colon >= 0) {
      node = reader.at;
      upTo(reader, 'p', reader.at + line.slice(reader.at, colon).trimEnd().length);
      upTo(reader, '', colon + 1);
    }
    value(reader, node);
  });
}

// TOML 1.0.0: comments, keys, tables, arrays of tables, strings, integers, floats, booleans and date-times.
const tomlKeyPart = /[A-Za-z\d_-]+|"(?:[^"\\]|\\.)*"|'[^']*'/y;
const tomlDot = /[ \t]*\.[ \t]*/y;
const tomlKey = /(?:[A-Za-z\d_-]+|"(?:[^"\\]|\\.)*"|'[^']*')(?:[ \t]*\.[ \t]*(?:[A-Za-z\d_-]+|"(?:[^"\\]|\\.)*"|'[^']*'))*[ \t]*=/y;
const tomlHeader = /\[\[?[ \t]*(?:[A-Za-z\d_-]+|"(?:[^"\\]|\\.)*"|'[^']*')(?:[ \t]*\.[ \t]*(?:[A-Za-z\d_-]+|"(?:[^"\\]|\\.)*"|'[^']*'))*[ \t]*\]\]?(?=[ \t]*(?:#|$))/y;
const tomlDate = /\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?(?:[Zz]|[+-]\d{2}:\d{2})?|\d{2}:\d{2}:\d{2}(?:\.\d+)?/y;
const tomlNumber = /[+-]?(?:0x[\da-fA-F_]+|0o[0-7_]+|0b[01_]+|inf|nan|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?[\d_]+)?)/y;
const tomlWord = /[A-Za-z_][\w-]*/y;

/** Where a multi-line string's closing delimiter ends from `from` on, with up to two quotes of content before it. */
function tomlMultilineEnd(line: string, from: number, quote: string): number {
  for (let index = from; index < line.length; index++) {
    if (quote === '"""' && line[index] === '\\') index++;
    else if (line.startsWith(quote, index)) {
      let end = index + 3;
      while (end < index + 5 && line[end] === quote[0]) end++;
      return end;
    }
  }
  return -1;
}

function tomlTokenizer(): Tokenize {
  let open: string | undefined;
  return lineTokenizer(reader => {
    const { line } = reader;
    let keyAllowed = true;
    if (open !== undefined) {
      const end = tomlMultilineEnd(line, 0, open);
      upTo(reader, 's', end < 0 ? line.length : end);
      if (end < 0) return;
      open = undefined;
      keyAllowed = false;
    }
    takeMatch(reader, whitespace, '');
    if (keyAllowed && takeMatch(reader, tomlHeader, 'k')) keyAllowed = false;
    const brackets: string[] = [];
    while (reader.at < line.length) {
      const current = line[reader.at]!;
      if (takeMatch(reader, whitespace, '')) continue;
      if (keyAllowed && ahead(reader, tomlKey)) {
        do {
          takeMatch(reader, tomlKeyPart, 'p');
        } while (takeMatch(reader, tomlDot, ''));
        keyAllowed = false;
      } else if (current === '#') {
        upTo(reader, 'c', line.length);
      } else if (line.startsWith('"""', reader.at) || line.startsWith("'''", reader.at)) {
        const quote = line.slice(reader.at, reader.at + 3);
        const end = tomlMultilineEnd(line, reader.at + 3, quote);
        if (end < 0) open = quote;
        upTo(reader, 's', end < 0 ? line.length : end);
      } else if (current === '"' || current === "'") {
        const end = quoteEnd(line, reader.at, current === '"');
        upTo(reader, 's', end < 0 ? line.length : end);
      } else if (takeMatch(reader, tomlDate, 'n') || /[\d+-]/.test(current) && takeMatch(reader, tomlNumber, 'n')) {
        continue;
      } else if (ahead(reader, tomlWord)) {
        const word = ahead(reader, tomlWord)!;
        const kind = word === 'true' || word === 'false' ? 'k' : word === 'inf' || word === 'nan' ? 'n' : '';
        upTo(reader, kind, reader.at + word.length);
      } else {
        if (current === '{' || current === '[') brackets.push(current);
        else if (current === '}' || current === ']') brackets.pop();
        keyAllowed = current === '{' || current === ',' && brackets.at(-1) === '{';
        upTo(reader, '', reader.at + 1);
      }
    }
  });
}

// CommonMark 0.31 §§4.2, 4.5, 4.7, 6.1, 6.3, 6.4, 6.5 and 6.6, with YAML front matter as the static site tools read it.
const markdownFence = /^ {0,3}(`{3,}|~{3,})/;
const markdownHeading = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const markdownReference = /^ {0,3}\[[^\]]+\]:[ \t]*/;
const markdownTarget = /<[^>\n]*>|[^\s)]+/y;
const markdownAutolink = /<[A-Za-z][\w+.-]{1,31}:[^\s<>]*>/y;
const markdownText = /[^\\<`\]]+/y;
const frontMatterEnd = /^(?:---|\.\.\.)[ \t]*$/;

/** The end of a code span that opens with the backtick run at `at`: after the closing run of the same length, or -1. */
function codeSpanEnd(line: string, at: number, length: number): number {
  const run = '`'.repeat(length);
  for (let index = line.indexOf(run, at + length); index >= 0; index = line.indexOf(run, index + 1)) {
    if (line[index - 1] !== '`' && line[index + length] !== '`') return index + length;
  }
  return -1;
}

function markdownTokenizer(): Tokenize {
  let first = true;
  let frontMatter: Tokenize | undefined;
  let fence: string | undefined;
  let comment = false;

  function inline(reader: Reader): void {
    const { line } = reader;
    while (reader.at < line.length) {
      if (comment) comment = !closeWith(reader, '-->', 'c');
      else if (line[reader.at] === '\\') upTo(reader, '', Math.min(reader.at + 2, line.length));
      else if (line.startsWith('<!--', reader.at)) comment = !closeWith(reader, '-->', 'c', reader.at + 4);
      else if (line[reader.at] === '`') {
        const length = /`+/y.exec(line.slice(reader.at))![0].length;
        const end = codeSpanEnd(line, reader.at, length);
        upTo(reader, end < 0 ? '' : 's', end < 0 ? reader.at + length : end);
      } else if (line.startsWith('](', reader.at)) {
        upTo(reader, '', reader.at + 2);
        takeMatch(reader, markdownTarget, 'p');
      } else if (ahead(reader, markdownAutolink)) {
        const link = ahead(reader, markdownAutolink)!;
        upTo(reader, '', reader.at + 1);
        upTo(reader, 'p', reader.at + link.length - 2);
        upTo(reader, '', reader.at + 1);
      } else if (!takeMatch(reader, markdownText, '')) upTo(reader, '', reader.at + 1);
    }
  }

  return lineTokenizer(reader => {
    const { line } = reader;
    const opening = first;
    first = false;
    if (opening && /^---[ \t]*$/.test(line)) {
      frontMatter = yamlTokenizer();
      return upTo(reader, 'k', line.length);
    }
    if (frontMatter) {
      if (frontMatterEnd.test(line)) {
        frontMatter = undefined;
        return upTo(reader, 'k', line.length);
      }
      for (const [kind, value] of frontMatter(line)) reader.emit(kind, value);
      return;
    }
    if (fence !== undefined) {
      const closing = markdownFence.exec(line);
      if (closing && closing[1]![0] === fence[0] && closing[1]!.length >= fence.length && !line.slice(closing[0].length).trim()) {
        fence = undefined;
      }
      return upTo(reader, 's', line.length);
    }
    if (!comment) {
      const opened = markdownFence.exec(line);
      if (opened && !(opened[1]![0] === '`' && line.slice(opened[0].length).includes('`'))) {
        fence = opened[1];
        return upTo(reader, 's', line.length);
      }
      if (markdownHeading.test(line)) return upTo(reader, 'k', line.length);
      const reference = markdownReference.exec(line);
      if (reference) {
        upTo(reader, '', reference[0].length);
        takeMatch(reader, markdownTarget, 'p');
      }
    }
    inline(reader);
  });
}

// HTML Living Standard §13.1 and §13.2.5: comments, tags, attributes and character references. Script and style
// bodies take the syntax the inspection declares for JavaScript, TypeScript or the style language.
const markupTagName = /<\/?[A-Za-z][\w:.-]*/y;
const markupDeclaration = /<![A-Za-z]+/y;
const markupEntity = /&(?:#\d+|#[xX][\da-fA-F]+|[A-Za-z][A-Za-z\d]*);/y;
const markupText = /[^<&]+/y;
const markupAttribute = /[^ \t"'>/=]+/y;
const markupUnquoted = /[^ \t>]+/y;
const scriptTypes = new Set(['', 'module', 'text/javascript', 'application/javascript', 'text/ecmascript',
  'application/ecmascript', 'text/babel', 'text/jsx']);

interface MarkupTag {
  readonly name: string;
  readonly closing: boolean;
  readonly attributes: Map<string, string>;
  attribute?: string;
}

/** How a script or style body is coloured: by its declared language's syntax, JSON by the JSON scanner, else plain. */
function embeddedTokenizer({ name, attributes }: MarkupTag): Tokenize {
  const lang = attributes.get('lang')?.toLowerCase();
  if (name === 'style') return tokenizer(syntaxById(lang ?? 'css'));
  const type = attributes.get('type')?.toLowerCase().trim() ?? '';
  if (/(?:^|[/+])json$|^importmap$/.test(type)) return jsonTokenizer();
  if (!scriptTypes.has(type)) return tokenizer(undefined);
  const id = lang === undefined || lang === 'js' || lang === 'javascript' || lang === 'jsx' ? 'javascript'
    : lang === 'ts' || lang === 'typescript' || lang === 'tsx' ? 'typescript' : undefined;
  return tokenizer(id === undefined ? undefined : syntaxById(id));
}

function markupTokenizer(): Tokenize {
  let mode: 'text' | 'tag' | 'comment' = 'text';
  let tag: MarkupTag | undefined;
  let awaitingValue = false;
  let openQuote: string | undefined;
  let embedded: { readonly end: string; readonly tokenize: Tokenize } | undefined;

  function attributeValue(reader: Reader, quote: string, from: number): void {
    const { line } = reader;
    const close = line.indexOf(quote, from);
    const end = close < 0 ? line.length : close + 1;
    if (tag?.attribute !== undefined) {
      const earlier = openQuote === undefined ? '' : tag.attributes.get(tag.attribute) ?? '';
      tag.attributes.set(tag.attribute, earlier + line.slice(from, close < 0 ? end : close));
    }
    openQuote = close < 0 ? quote : undefined;
    upTo(reader, 's', end);
  }

  function inTag(reader: Reader): void {
    const { line } = reader;
    const current = line[reader.at]!;
    if (openQuote !== undefined) return attributeValue(reader, openQuote, reader.at);
    if (takeMatch(reader, whitespace, '')) return;
    if (line.startsWith('/>', reader.at) || current === '>') {
      upTo(reader, '', reader.at + (current === '>' ? 1 : 2));
      mode = 'text';
      if (current === '>' && tag && !tag.closing && (tag.name === 'script' || tag.name === 'style')) {
        embedded = { end: '</' + tag.name, tokenize: embeddedTokenizer(tag) };
      }
    } else if (awaitingValue) {
      awaitingValue = false;
      if (current === '"' || current === "'") {
        upTo(reader, 's', reader.at + 1);
        attributeValue(reader, current, reader.at);
      } else if (current === '{') {
        // A Svelte or JSX expression stays plain to its closing brace.
        let depth = 0;
        let end = reader.at;
        for (; end < line.length; end++) if (line[end] === '{') depth++; else if (line[end] === '}' && --depth === 0) break;
        upTo(reader, '', Math.min(end + 1, line.length));
      } else {
        const found = ahead(reader, markupUnquoted) ?? '';
        if (tag?.attribute !== undefined) tag.attributes.set(tag.attribute, found);
        upTo(reader, 's', reader.at + found.length);
      }
    } else if (current === '=') {
      awaitingValue = true;
      upTo(reader, '', reader.at + 1);
    } else if (ahead(reader, markupAttribute)) {
      const name = ahead(reader, markupAttribute)!;
      if (tag) tag.attribute = name.toLowerCase();
      upTo(reader, 'p', reader.at + name.length);
    } else upTo(reader, '', reader.at + 1);
  }

  function inText(reader: Reader): void {
    const { line } = reader;
    if (line.startsWith('<!--', reader.at)) {
      mode = closeWith(reader, '-->', 'c', reader.at + 4) ? 'text' : 'comment';
      return;
    }
    const opened = ahead(reader, markupTagName) ?? ahead(reader, markupDeclaration);
    if (opened) {
      const closing = opened.startsWith('</');
      const marker = closing || opened.startsWith('<!') ? 2 : 1;
      upTo(reader, '', reader.at + marker);
      upTo(reader, 'k', reader.at + opened.length - marker);
      tag = { name: opened.slice(marker).toLowerCase(), closing, attributes: new Map() };
      mode = 'tag';
      awaitingValue = false;
    } else if (!takeMatch(reader, markupEntity, 'n') && !takeMatch(reader, markupText, '')) {
      upTo(reader, '', reader.at + 1);
    }
  }

  return lineTokenizer(reader => {
    const { line } = reader;
    while (reader.at < line.length) {
      if (embedded) {
        const found = line.toLowerCase().indexOf(embedded.end, reader.at);
        const stop = found < 0 ? line.length : found;
        if (stop > reader.at) for (const [kind, value] of embedded.tokenize(line.slice(reader.at, stop))) reader.emit(kind, value);
        reader.at = stop;
        if (found >= 0) embedded = undefined;
      } else if (mode === 'comment') {
        if (closeWith(reader, '-->', 'c')) mode = 'text';
      } else if (mode === 'tag') inTag(reader);
      else inText(reader);
    }
  });
}

// Bash Reference Manual §§3.1.2, 3.1.3 and 3.2.1. Colour complete unquoted words without parsing their command position.
const bashGrammar = {
  ...grammarOf({ keywords: ['case', 'coproc', 'do', 'done', 'elif', 'else', 'esac', 'fi', 'for', 'function',
    'if', 'in', 'select', 'then', 'time', 'until', 'while'] }),
  forms: [
    form('s', "$'", "'"), form('s', '$"', '"'),
    form('s', "'", "'", false, true), form('s', '"', '"'),
  ],
};
// fish documentation, Language: the block, conditional and combiner keywords. Single quotes take \' and \\ escapes.
const fishGrammar = {
  ...grammarOf({ keywords: ['and', 'begin', 'break', 'case', 'continue', 'else', 'end', 'for', 'function', 'if', 'in',
    'not', 'or', 'return', 'switch', 'while'] }),
  forms: [form('s', "'", "'"), form('s', '"', '"')],
};
const shellBoundary = /^[ \t;|&()<>]$/;
const shellWord = /^(?:[^ \t;|&()<>'"\\$]|\$(?!['"]))+/;

function scanShellLine(cursor: Cursor): void {
  let wordStart = true;
  while (cursor.at < cursor.line.length) wordStart = scanShellPart(cursor, wordStart);
}

/** Returns whether the next token begins a shell word. */
function scanShellPart(cursor: Cursor, wordStart: boolean): boolean {
  if (marked(cursor)) return false;
  const current = char(cursor)!;
  if (wordStart && current === '#') {
    take(cursor, 'c', cursor.line.length);
    return false;
  }
  if (shellBoundary.test(current)) {
    take(cursor, '', cursor.at + 1);
    return true;
  }
  if (current === '\\') {
    take(cursor, '', Math.min(cursor.at + 2, cursor.line.length));
    return false;
  }
  const word = shellWord.exec(cursor.line.slice(cursor.at))![0];
  const next = char(cursor, word.length);
  const keyword = wordStart && (next === undefined || shellBoundary.test(next)) && cursor.grammar.keywords.has(word);
  take(cursor, keyword ? 'k' : '', cursor.at + word.length);
  return false;
}

/** Shell scripts, rc files included, by the Bash scanner; fish scripts by the same scanner with fish's keywords. */
function shellTokenizer(path: string): Tokenize {
  return scanLines(/\.fish$/i.test(path) ? fishGrammar : bashGrammar, scanShellLine);
}

const scanners: Readonly<Record<string, (path: string) => Tokenize | undefined>> = {
  json: jsonTokenizer, yaml: yamlTokenizer, toml: tomlTokenizer, markdown: markdownTokenizer,
  html: markupTokenizer, vue: markupTokenizer, svelte: markupTokenizer, shell: shellTokenizer, bash: shellTokenizer,
  lockfile: path => {
    const format = lockfileFormat(path);
    return format === undefined ? undefined : scanners[format]!(path);
  },
};

/** The viewer's own scanner for a file of the given language id, where it has one. */
export function formatTokenizer(language: string | undefined, path: string): Tokenize | undefined {
  return language !== undefined && Object.hasOwn(scanners, language) ? scanners[language]!(path) : undefined;
}
