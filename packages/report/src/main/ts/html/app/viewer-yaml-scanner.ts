// The viewer's own YAML scanner: YAML 1.2.2 §§6.6, 6.8, 7.3, 8.1 and 8.2, and the core schema's literals in §10.3.2.
import { ahead, isQuote, lineTokenizer, quoteEnd, takeMatch, upTo, whitespace } from './viewer-data-scanners.js';
import type { Reader, Tokenize } from './viewer-data-scanners.js';

const yamlNumber = /^(?:[-+]?(?:\d[\d_]*(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?|0o[0-7]+|0x[\da-fA-F]+|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/;
const yamlLiteral = /^(?:true|True|TRUE|false|False|FALSE|null|Null|NULL|~)$/;
const yamlIndent = /^[ \t]*/;
const yamlDocument = /(?:---|\.\.\.)(?=[ \t]|$)/y;
const yamlEntry = /[-?:](?=[ \t]|$)/y;
const yamlProperty = /[&*!][^ \t,[\]{}]*/y;
const yamlBlockHeader = /[|>][-+\d]*(?=[ \t]|$)/y;
const yamlKeyColon = /[ \t]*:(?=[ \t]|$)/y;
const yamlFlowColon = /[ \t]*:/y;
// A plain scalar stops at a comment, at a colon that a space or the line's end follows, and in a flow collection also
// at a flow indicator and at a colon that one follows.
const blockPlain = /(?:[^#:]|(?<![ \t])#|:(?=[^ \t]))*/y;
const flowPlain = /(?:[^#:,[\]{}]|(?<![ \t])#|:(?=[^ \t,[\]{}]))*/y;
const flowDepth = new Map([['[', 1], ['{', 1], [']', -1], ['}', -1]]);

/**
 * What carries from one line to the next, the indentation a block scalar's lines must exceed and a quoted scalar still
 * open, and within a value how deep in flow collections the scan stands.
 */
interface YamlState {
  block: number | undefined;
  quoted: string | undefined;
  flow: number;
}

export function yamlTokenizer(): Tokenize {
  const state: YamlState = { block: undefined, quoted: undefined, flow: 0 };
  return lineTokenizer(reader => {
    const indent = yamlIndent.exec(reader.line)![0].length;
    if (inBlockScalar(reader, state, indent)) return;
    if (state.quoted === undefined) yamlLine(reader, state, indent);
    else continuedQuote(reader, state, indent);
  });
}

/** Takes a line of an open block scalar whole, and says whether the line was one. */
function inBlockScalar(reader: Reader, state: YamlState, indent: number): boolean {
  if (state.block === undefined) return false;
  if (indent < reader.line.length && indent <= state.block) {
    state.block = undefined;
    return false;
  }
  upTo(reader, '', indent);
  upTo(reader, 's', reader.line.length);
  return true;
}

function continuedQuote(reader: Reader, state: YamlState, indent: number): void {
  const quote = state.quoted!;
  const end = yamlQuoteEnd(quote + reader.line, 0);
  upTo(reader, 's', end < 0 ? reader.line.length : end - 1);
  if (end < 0) return;
  state.quoted = undefined;
  yamlValue(reader, state, indent);
}

/** A line outside any scalar: a document marker, a comment, or entry and key indicators before a value. */
function yamlLine(reader: Reader, state: YamlState, indent: number): void {
  const { line } = reader;
  upTo(reader, '', indent);
  if (indent === 0 && takeMatch(reader, yamlDocument, 'k')) return yamlValue(reader, state, 0);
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
  yamlValue(reader, state, node);
}

/** Where a mapping key that starts at `at` ends with its colon: the colon's index, or -1 where no key starts. */
function yamlKeyEnd(line: string, at: number): number {
  const first = line[at]!;
  if (isQuote(first)) return quotedKeyEnd(line, at);
  if ('[]{},#&*!|>%@`'.includes(first)) return -1;
  const end = plainEnd(line, at, blockPlain);
  return line[end] === ':' ? end : -1;
}

function quotedKeyEnd(line: string, at: number): number {
  const end = yamlQuoteEnd(line, at);
  yamlKeyColon.lastIndex = end;
  return end >= 0 && yamlKeyColon.test(line) ? yamlKeyColon.lastIndex - 1 : -1;
}

/** Where a quoted scalar that opens at `at` ends: a double-quoted one takes escapes, a single-quoted one doubles its quote. */
function yamlQuoteEnd(line: string, at: number): number {
  if (line[at] === '"') return quoteEnd(line, at, true);
  for (let index = line.indexOf("'", at + 1); index >= 0; index = line.indexOf("'", index + 2)) {
    if (line[index + 1] !== "'") return index + 1;
  }
  return -1;
}

function plainEnd(line: string, at: number, pattern: RegExp): number {
  pattern.lastIndex = at;
  pattern.test(line);
  return pattern.lastIndex;
}

/** Scans a value: scalars, quoted scalars, properties, flow collections and a block scalar's header. */
function yamlValue(reader: Reader, state: YamlState, node: number): void {
  state.flow = 0;
  while (reader.at < reader.line.length) {
    if (!takeMatch(reader, whitespace, '')) yamlToken(reader, state, node);
  }
}

function yamlToken(reader: Reader, state: YamlState, node: number): void {
  const { line, at } = reader;
  const current = line[at]!;
  if (current === '#' && (at === 0 || line[at - 1] === ' ' || line[at - 1] === '\t')) upTo(reader, 'c', line.length);
  else if (isQuote(current)) quotedScalar(reader, state, current);
  else if (!takeMatch(reader, yamlProperty, 'k')) bareToken(reader, state, node);
}

function quotedScalar(reader: Reader, state: YamlState, quote: string): void {
  const { line } = reader;
  const end = yamlQuoteEnd(line, reader.at);
  if (end < 0) {
    state.quoted = quote;
    return upTo(reader, 's', line.length);
  }
  yamlFlowColon.lastIndex = end;
  upTo(reader, state.flow > 0 && yamlFlowColon.test(line) ? 'p' : 's', end);
}

/** A block scalar's header, a flow indicator, or a plain scalar. */
function bareToken(reader: Reader, state: YamlState, node: number): void {
  const depth = flowDepth.get(reader.line[reader.at]!);
  if (state.flow === 0 && takeMatch(reader, yamlBlockHeader, '')) state.block = node;
  else if (depth !== undefined) {
    state.flow = Math.max(0, state.flow + depth);
    upTo(reader, '', reader.at + 1);
  } else plainScalar(reader, state.flow > 0);
}

function plainScalar(reader: Reader, flow: boolean): void {
  const { line, at } = reader;
  const end = plainEnd(line, at, flow ? flowPlain : blockPlain);
  const scalar = line.slice(at, end).trimEnd();
  if (!scalar) return upTo(reader, '', at + 1);
  const kind = flow && line[end] === ':' ? 'p' : yamlNumber.test(scalar) ? 'n' : yamlLiteral.test(scalar) ? 'k' : '';
  upTo(reader, kind, at + scalar.length);
}
