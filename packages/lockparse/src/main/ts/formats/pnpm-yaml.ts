// A YAML subset reader for the files pnpm writes: block mappings and sequences, explicit keys, flow collections,
// plain, quoted and block scalars, comments and document markers. Anchors, aliases, tags and directives are refused.
// Scalars stay strings and an empty value is null. Keys from the file live in Maps, never in plain objects.

import { Flow, nestingLimit } from './pnpm-yaml-flow.js';
import { gather, isContent, splitDocuments } from './pnpm-yaml-lines.js';
import type { Line } from './pnpm-yaml-lines.js';
import { blockScalar, splitKey, stripComment } from './pnpm-yaml-scalar.js';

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

export function readYamlDocuments(text: string): YamlDocument[] {
  return splitDocuments(text).filter(lines => lines.some(isContent)).map(lines => new Reader(lines).document());
}

/** Whether the text starts with an indicator such as `-`, `?` or `:`, alone or before a space. */
function indicates(text: string, indicator: string): boolean {
  return text[0] === indicator && (text.length === 1 || text[1] === ' ');
}

function startsMapping(text: string): boolean {
  return indicates(text, '?') || splitKey(text) !== undefined;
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
    if (indicates(line.text, '-')) return this.sequence(indent, depth);
    if (startsMapping(line.text)) return this.mapping(indent, depth);
    return this.inline(line, line.text, indent - 1, depth);
  }

  private mapping(indent: number, depth: number): YamlMap {
    const map: YamlMap = new Map();
    const spans = new Map<string, YamlSpan>();
    this.spans.set(map, spans);
    for (let line = this.next(); line !== undefined && line.indent === indent; line = this.next()) {
      const start = line.number;
      const [key, value] = indicates(line.text, '?') ? this.explicitEntry(line, indent, depth) : this.entry(line, indent, depth);
      if (map.has(key)) throw new Error('Duplicate YAML mapping key');
      map.set(key, value);
      spans.set(key, { line: start, endLine: this.last });
    }
    const after = this.next();
    if (after !== undefined && after.indent > indent) throw new Error('Unexpected YAML indentation');
    return map;
  }

  private entry(line: Line, indent: number, depth: number): [string, YamlValue] {
    const split = splitKey(line.text);
    if (split === undefined) throw new Error('Expected a YAML mapping entry');
    return [split.key, this.value(line, split.rest, indent, depth, false)];
  }

  private explicitEntry(line: Line, indent: number, depth: number): [string, YamlValue] {
    const key = this.explicitKey(line);
    const colon = this.next();
    const valued = colon !== undefined && colon.indent === indent && indicates(colon.text, ':');
    return [key, valued ? this.value(colon, colon.text.slice(1), indent, depth, true) : null];
  }

  private explicitKey(line: Line): string {
    const text = line.text.slice(1).trimStart();
    const key = text === '' ? null : this.inline(line, text, line.indent, 0);
    if (typeof key !== 'string') throw new Error('Unsupported complex YAML key');
    return key;
  }

  /** The value after a key, a sequence dash or an explicit value colon: inline, or nested on the following lines. */
  private value(line: Line, rest: string, indent: number, depth: number, compact: boolean): YamlValue {
    const trimmed = rest.trimStart();
    if (trimmed === '' || trimmed.startsWith('#')) return this.nested(line, indent, depth, compact);
    if (compact && (indicates(trimmed, '-') || startsMapping(trimmed))) {
      // A compact nested node: read it as if it started on its own line at this column.
      line.indent += line.text.length - trimmed.length;
      line.text = trimmed;
      return this.node(line.indent, depth + 1);
    }
    return this.inline(line, trimmed, indent, depth);
  }

  /** A value on the lines below its key or dash; a key's sequence may also start at the key's own indentation. */
  private nested(line: Line, indent: number, depth: number, compact: boolean): YamlValue {
    this.take(line);
    const nested = this.next();
    if (nested !== undefined && nested.indent > indent) return this.node(nested.indent, depth + 1);
    const sequence = nested !== undefined && nested.indent === indent && indicates(nested.text, '-') && !compact
      && !indicates(line.text, '-');
    return sequence ? this.sequence(indent, depth + 1) : null;
  }

  private sequence(indent: number, depth: number): YamlValue[] {
    const items: YamlValue[] = [];
    for (let line = this.next(); line !== undefined && line.indent === indent && indicates(line.text, '-'); line = this.next()) {
      items.push(this.value(line, line.text.slice(1), indent, depth, true));
    }
    return items;
  }

  /** A scalar or flow collection that starts on this line; quoted and flow nodes may continue on the next lines. */
  private inline(line: Line, text: string, indent: number, depth: number): YamlValue {
    if (/^[&*!%@`]/.test(text)) throw new Error('Unsupported YAML node property');
    if (text.startsWith('|') || text.startsWith('>')) {
      const [value, last] = blockScalar(this.lines, line, text, indent);
      this.take(last);
      return value;
    }
    if (/^[[{'"]/.test(text)) return this.flow(line, text, depth);
    this.take(line);
    const value = stripComment(text).trim();
    return value === '' ? null : value;
  }

  private flow(line: Line, text: string, depth: number): YamlValue {
    const source = gather(this.lines, line, text);
    this.take(source.last);
    const flow = new Flow(source.text);
    const value = flow.node(depth);
    flow.finish(source.end);
    return value;
  }
}
