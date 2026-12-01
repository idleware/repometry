// A YAML subset reader for the files pnpm writes: block mappings and sequences, explicit keys, flow collections,
// plain, quoted and block scalars, comments and document markers. Anchors, aliases, tags and directives are refused.
// Scalars stay strings and an empty value is null. Keys from the file live in Maps, never in plain objects.

export type YamlValue = string | null | YamlMap | YamlValue[];
export type YamlMap = Map<string, YamlValue>;

export interface YamlSpan {
  readonly line: number;
  readonly endLine: number;
}

export interface YamlDocument {
  readonly root: YamlMap;
  /** Line ranges of block mapping entries, by mapping and key. */
  readonly spans: WeakMap<YamlMap, ReadonlyMap<string, YamlSpan>>;
}

interface Line {
  indent: number;
  text: string;
  readonly number: number;
  readonly position: number;
}

const nestingLimit = 64;

export function readYamlDocuments(text: string): YamlDocument[] {
  const documents: Line[][] = [[]];
  let number = 0;
  for (const raw of text.replace(/^﻿/, '').split('\n')) {
    number++;
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (/^(?:---|\.\.\.)(?:\s|$)/.test(line)) {
      const rest = line.slice(3).trim();
      if (rest !== '' && !rest.startsWith('#')) throw new Error('Unsupported YAML document content');
      documents.push([]);
      continue;
    }
    const indent = /^ */.exec(line)![0].length;
    const rest = line.slice(indent);
    if (rest.startsWith('\t')) throw new Error('YAML indentation must not use tabs');
    if (indent === 0 && rest.startsWith('%')) throw new Error('Unsupported YAML directive');
    const lines = documents.at(-1)!;
    lines.push({ indent, text: rest.trim() === '' ? '' : rest, number, position: lines.length });
  }
  return documents.filter(lines => lines.some(isContent)).map(lines => new Reader(lines).document());
}

function isContent(line: Line): boolean {
  return line.text !== '' && !line.text.startsWith('#');
}

function isDash(text: string): boolean {
  return text === '-' || text.startsWith('- ');
}

function isQuestion(text: string): boolean {
  return text === '?' || text.startsWith('? ');
}

class Reader {
  private index = 0;
  private last = 0;
  private readonly spans = new WeakMap<YamlMap, Map<string, YamlSpan>>();

  constructor(private readonly lines: readonly Line[]) {}

  document(): YamlDocument {
    const root = this.node(this.next()!.indent, 0);
    if (!(root instanceof Map)) throw new Error('A pnpm lockfile must be a YAML mapping');
    if (this.next() !== undefined) throw new Error('Unexpected YAML content');
    return { root, spans: this.spans };
  }

  /** The next content line, skipping blank and comment lines. */
  private next(): Line | undefined {
    while (this.index < this.lines.length && !isContent(this.lines[this.index]!)) this.index++;
    return this.lines[this.index];
  }

  private take(line: Line): void {
    this.index = line.position + 1;
    this.last = line.number;
  }

  /** Read the node that starts on the current line, at that line's indentation. */
  private node(indent: number, depth: number): YamlValue {
    if (depth > nestingLimit) throw new Error('YAML nesting is too deep');
    const line = this.next()!;
    if (isDash(line.text)) return this.sequence(indent, depth);
    if (isQuestion(line.text) || splitKey(line.text) !== undefined) return this.mapping(indent, depth);
    return this.inline(line, line.text, indent - 1, depth);
  }

  private mapping(indent: number, depth: number): YamlMap {
    const map: YamlMap = new Map();
    const spans = new Map<string, YamlSpan>();
    this.spans.set(map, spans);
    for (let line = this.next(); line !== undefined && line.indent === indent; line = this.next()) {
      const start = line.number;
      let key: string;
      let value: YamlValue;
      if (isQuestion(line.text)) {
        key = this.explicitKey(line);
        const colon = this.next();
        value = colon !== undefined && colon.indent === indent && (colon.text === ':' || colon.text.startsWith(': '))
          ? this.value(colon, colon.text.slice(1), 1, indent, depth, true) : null;
      } else {
        const split = splitKey(line.text);
        if (split === undefined) throw new Error('Expected a YAML mapping entry');
        key = split.key;
        value = this.value(line, split.rest, line.text.length - split.rest.length, indent, depth, false);
      }
      if (map.has(key)) throw new Error('Duplicate YAML mapping key');
      map.set(key, value);
      spans.set(key, { line: start, endLine: this.last });
    }
    const after = this.next();
    if (after !== undefined && after.indent > indent) throw new Error('Unexpected YAML indentation');
    return map;
  }

  private explicitKey(line: Line): string {
    const text = line.text.slice(1).trimStart();
    const key = text === '' ? null : this.inline(line, text, line.indent, 0);
    if (typeof key !== 'string') throw new Error('Unsupported complex YAML key');
    return key;
  }

  /** The value after a key, a sequence dash or an explicit value colon: inline, or nested on the following lines. */
  private value(line: Line, rest: string, column: number, indent: number, depth: number, compact: boolean): YamlValue {
    const trimmed = rest.trimStart();
    if (trimmed === '' || trimmed.startsWith('#')) {
      this.take(line);
      const nested = this.next();
      if (nested !== undefined && nested.indent > indent) return this.node(nested.indent, depth + 1);
      if (nested !== undefined && nested.indent === indent && isDash(nested.text) && !compact && !isDash(line.text)) {
        return this.sequence(indent, depth + 1);
      }
      return null;
    }
    if (compact && (isDash(trimmed) || isQuestion(trimmed) || splitKey(trimmed) !== undefined)) {
      // A compact nested node: read it as if it started on its own line at this column.
      line.indent += column + rest.length - trimmed.length;
      line.text = trimmed;
      return this.node(line.indent, depth + 1);
    }
    return this.inline(line, trimmed, indent, depth);
  }

  private sequence(indent: number, depth: number): YamlValue[] {
    const items: YamlValue[] = [];
    for (let line = this.next(); line !== undefined && line.indent === indent && isDash(line.text); line = this.next()) {
      items.push(this.value(line, line.text.slice(1), 1, indent, depth, true));
    }
    return items;
  }

  /** A scalar or flow collection that starts on this line; quoted and flow nodes may continue on the next lines. */
  private inline(line: Line, text: string, indent: number, depth: number): YamlValue {
    if (/^[&*!%@`]/.test(text)) throw new Error('Unsupported YAML node property');
    if (text.startsWith('|') || text.startsWith('>')) return this.blockScalar(line, text, indent);
    if (/^[[{'"]/.test(text)) {
      const source = this.gather(line, text);
      const flow = new Flow(source.text);
      const value = flow.node(depth);
      flow.finish(source.end);
      return value;
    }
    this.take(line);
    const value = stripComment(text).trim();
    return value === '' ? null : value;
  }

  /** Collect the text of a flow collection or quoted scalar until it closes. */
  private gather(line: Line, start: string): { text: string; end: number } {
    let text = start;
    let current = line;
    let position = 0;
    let depth = 0;
    let quote: string | undefined;
    let previous: string | undefined;
    for (;;) {
      for (; position < text.length; position++) {
        const char = text[position]!;
        if (quote === '\'') {
          if (char === '\'' && text[position + 1] === '\'') position++;
          else if (char === '\'') quote = undefined;
        } else if (quote === '"') {
          if (char === '\\') position++;
          else if (char === '"') quote = undefined;
        } else if ((char === '\'' || char === '"') && (previous === undefined || /[[{,:?]/.test(previous))) {
          quote = char;
        } else if (char === '{' || char === '[') {
          depth++;
        } else if (char === '}' || char === ']') {
          depth--;
        } else if (char === '#' && /\s/.test(text[position - 1] ?? '')) {
          throw new Error('Unsupported comment in a YAML flow node');
        }
        if (!/\s/.test(char)) previous = char;
        if (quote === undefined && depth <= 0) {
          this.take(current);
          return { text, end: position + 1 };
        }
      }
      const following = this.lines[current.position + 1];
      if (following === undefined) throw new Error('Unterminated YAML flow node');
      current = following;
      text += '\n' + ' '.repeat(following.indent) + following.text;
    }
  }

  private blockScalar(line: Line, header: string, indent: number): string {
    const match = /^([|>])([+-]?)([1-9]?)([+-]?)\s*(?:#.*)?$/.exec(header);
    if (match === null) throw new Error('Invalid YAML block scalar header');
    this.take(line);
    const parts: string[] = [];
    let width = match[3] ? indent + Number(match[3]) : undefined;
    let kept = 0;
    for (let at = this.index; at < this.lines.length; at++) {
      const next = this.lines[at]!;
      if (next.text === '') {
        parts.push('');
        continue;
      }
      width ??= next.indent;
      if (next.indent < width || next.indent <= indent) break;
      parts.push(' '.repeat(next.indent - width) + next.text);
      kept = parts.length;
      this.take(next);
    }
    const lines = parts.slice(0, kept);
    const body = match[1] === '>' ? lines.reduce((all, part, at) => at === 0 ? part
      : all + (part === '' || lines[at - 1] === '' || part.startsWith(' ') ? '\n' : ' ') + part, '') : lines.join('\n');
    return (match[2] || match[4]) === '-' || body === '' ? body : body + '\n';
  }
}

/** Split `key: rest` into the key and the text after its colon. */
function splitKey(text: string): { key: string; rest: string } | undefined {
  if (text.startsWith('\'') || text.startsWith('"')) {
    const flow = new Flow(text);
    let key: string;
    try {
      key = flow.quoted();
    } catch {
      return undefined;
    }
    const after = text.slice(flow.position).trimStart();
    if (!after.startsWith(':') || !(after.length === 1 || /\s/.test(after[1]!))) return undefined;
    return { key, rest: after.slice(1) };
  }
  if (/^[[\]{}#&*!|>%@`,]/.test(text)) return undefined;
  for (let position = 0; position < text.length; position++) {
    if (text[position] === '#' && position > 0 && /\s/.test(text[position - 1]!)) return undefined;
    if (text[position] === ':' && (position + 1 === text.length || /\s/.test(text[position + 1]!))) {
      const key = text.slice(0, position).trimEnd();
      return key === '' ? undefined : { key, rest: text.slice(position + 1) };
    }
  }
  return undefined;
}

function stripComment(text: string): string {
  const match = /\s#/.exec(text);
  return match === null ? text : text.slice(0, match.index);
}

const escapes = new Map([['0', '\0'], ['a', '\x07'], ['b', '\b'], ['t', '\t'], ['\t', '\t'], ['n', '\n'], ['v', '\v'],
  ['f', '\f'], ['r', '\r'], ['e', '\x1b'], [' ', ' '], ['"', '"'], ['/', '/'], ['\\', '\\'], ['N', '\x85'], ['_', '\xa0'],
  ['L', ' '], ['P', ' ']]);

/** Reads a flow collection or a quoted scalar from one gathered source text. */
class Flow {
  position = 0;

  constructor(private readonly source: string) {}

  node(depth: number): YamlValue {
    if (depth > nestingLimit) throw new Error('YAML nesting is too deep');
    this.space();
    const char = this.source[this.position];
    if (char === '{') return this.map(depth);
    if (char === '[') return this.list(depth);
    if (char === '\'' || char === '"') return this.quoted();
    if (char !== undefined && /[&*!%@`]/.test(char)) throw new Error('Unsupported YAML node property');
    const start = this.position;
    while (this.position < this.source.length && !/[,[\]{}]/.test(this.source[this.position]!)
      && !(this.source[this.position] === ':' && /[\s,[\]{}]/.test(this.source[this.position + 1] ?? ' '))) this.position++;
    const value = this.source.slice(start, this.position).replace(/\s*\n\s*/g, ' ').trim();
    return value === '' ? null : value;
  }

  finish(end: number): void {
    if (this.position !== end) throw new Error('Malformed YAML flow node');
    const rest = this.source.slice(end);
    if (rest.trim() !== '' && !/^\s+#/.test(rest)) throw new Error('Unexpected text after a YAML flow node');
  }

  quoted(): string {
    const quote = this.source[this.position];
    let value = '';
    this.position++;
    for (;;) {
      const char = this.source[this.position++];
      if (char === undefined) throw new Error('Unterminated YAML quoted scalar');
      if (char === quote && quote === '\'' && this.source[this.position] === '\'') {
        value += '\'';
        this.position++;
      } else if (char === quote) {
        return value;
      } else if (char === '\n') {
        value = value.replace(/[ \t]+$/, '');
        let breaks = 0;
        while (/\s/.test(this.source[this.position] ?? '')) {
          if (this.source[this.position] === '\n') breaks++;
          this.position++;
        }
        value += breaks === 0 ? ' ' : '\n'.repeat(breaks);
      } else if (char === '\\' && quote === '"') {
        value += this.escape();
      } else {
        value += char;
      }
    }
  }

  private escape(): string {
    const char = this.source[this.position++] ?? '';
    const simple = escapes.get(char);
    if (simple !== undefined) return simple;
    const width = char === 'x' ? 2 : char === 'u' ? 4 : char === 'U' ? 8 : 0;
    const hex = this.source.slice(this.position, this.position + width);
    if (width === 0 || hex.length !== width || !/^[0-9a-fA-F]+$/.test(hex)) throw new Error('Invalid YAML escape');
    this.position += width;
    const code = Number.parseInt(hex, 16);
    if (code > 0x10ffff) throw new Error('Invalid YAML escape');
    return String.fromCodePoint(code);
  }

  private map(depth: number): YamlMap {
    const map: YamlMap = new Map();
    this.position++;
    for (this.space(); this.source[this.position] !== '}'; this.space()) {
      const key = this.node(depth + 1);
      if (typeof key !== 'string') throw new Error('Unsupported YAML flow key');
      this.space();
      let value: YamlValue = null;
      if (this.source[this.position] === ':') {
        this.position++;
        value = this.node(depth + 1);
        this.space();
      }
      if (map.has(key)) throw new Error('Duplicate YAML mapping key');
      map.set(key, value);
      if (this.source[this.position] === ',') this.position++;
      else if (this.source[this.position] !== '}') throw new Error('Malformed YAML flow mapping');
    }
    this.position++;
    return map;
  }

  private list(depth: number): YamlValue[] {
    const items: YamlValue[] = [];
    this.position++;
    for (this.space(); this.source[this.position] !== ']'; this.space()) {
      items.push(this.node(depth + 1));
      this.space();
      if (this.source[this.position] === ',') this.position++;
      else if (this.source[this.position] !== ']') throw new Error('Malformed YAML flow sequence');
    }
    this.position++;
    return items;
  }

  private space(): void {
    while (/\s/.test(this.source[this.position] ?? '')) this.position++;
  }
}
