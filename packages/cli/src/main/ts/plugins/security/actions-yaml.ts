// A line-based reader for the YAML subset that workflow files use: block mappings and sequences by indentation,
// plain, quoted and block scalars, single-line or multi-line flow collections, comments, anchors and aliases.
// Every node keeps the line it starts on, and scalars keep their source lines so expressions can be located.

interface Fragment {
  readonly text: string;
  readonly line: number;
}

export interface Scalar {
  readonly kind: 'scalar';
  readonly value: string;
  readonly line: number;
  readonly fragments: readonly Fragment[];
}

interface Mapping {
  readonly kind: 'map';
  readonly line: number;
  readonly entries: readonly Entry[];
}

interface Sequence {
  readonly kind: 'list';
  readonly line: number;
  readonly items: readonly YamlNode[];
}

export type YamlNode = Scalar | Mapping | Sequence;

export interface Entry {
  readonly key: string;
  readonly line: number;
  readonly value: YamlNode;
}

interface Line {
  readonly indent: number;
  readonly text: string;
  readonly line: number;
}

function scalar(value: string, line: number, fragments: readonly Fragment[] = []): Scalar {
  return { kind: 'scalar', value, line, fragments };
}

export function entriesOf(node: YamlNode | undefined): readonly Entry[] {
  return node?.kind === 'map' ? node.entries : [];
}

export function entryOf(node: YamlNode | undefined, key: string): Entry | undefined {
  return entriesOf(node).find(entry => entry.key === key);
}

export function valueOf(node: YamlNode | undefined, key: string): YamlNode | undefined {
  return entryOf(node, key)?.value;
}

export function textOf(node: YamlNode | undefined): string | undefined {
  return node?.kind === 'scalar' ? node.value : undefined;
}

export function itemsOf(node: YamlNode | undefined): readonly YamlNode[] {
  return node?.kind === 'list' ? node.items : [];
}

const keyPattern = /^(?:"((?:[^"\\]|\\.)*)"|'((?:[^']|'')*)'|([^\s#"'&*!|>%@`,[\]{}?:-][^#]*?|[?:-][^\s#][^#]*?))[ \t]*:(?=\s|$)/;
const propertyPattern = /^([&!])(\S*)(?:\s+|$)/;

function isItem(text: string): boolean {
  return /^-(?:\s|$)/.test(text);
}

function indentOf(raw: string): number {
  return raw.length - raw.trimStart().length;
}

class YamlReader {
  private position = 0;
  private readonly anchors = new Map<string, YamlNode>();
  private readonly lines: string[];

  constructor(text: string) {
    this.lines = text.split(/\r\n|\r|\n/);
  }

  read(): YamlNode {
    return this.node(-1) ?? scalar('', 1);
  }

  /** The next line with content; blank lines, comment lines and document markers are skipped. */
  private peek(): Line | undefined {
    for (; this.position < this.lines.length; this.position++) {
      const raw = this.lines[this.position]!;
      const text = raw.trim();
      if (text === '' || text.startsWith('#') || /^(?:(?:---|\.\.\.)(?:\s|$)|%)/.test(raw)) continue;
      return { indent: indentOf(raw), text, line: this.position + 1 };
    }
    return undefined;
  }

  private node(parent: number): YamlNode | undefined {
    const next = this.peek();
    if (next === undefined || next.indent <= parent) return undefined;
    if (isItem(next.text)) return this.sequence(next.indent, next.line);
    if (keyPattern.test(next.text)) return this.mapping(next.indent, next.line);
    this.position++;
    return this.inline(next.text, parent, next.line, false);
  }

  private sequence(indent: number, line: number): Sequence {
    const items: YamlNode[] = [];
    for (let next = this.peek(); next !== undefined && next.indent >= indent; next = this.peek()) {
      if (next.indent > indent) {
        this.position++; // A line no node owns: skip it rather than end the document.
        continue;
      }
      if (!isItem(next.text)) break;
      // Blank out the dash so the item content reads as a node indented past the sequence.
      const raw = this.lines[this.position]!;
      this.lines[this.position] = `${raw.slice(0, indent)} ${raw.slice(indent + 1)}`;
      items.push(this.node(indent) ?? scalar('', next.line));
    }
    return { kind: 'list', line, items };
  }

  private mapping(indent: number, line: number): Mapping {
    const entries: Entry[] = [];
    for (let next = this.peek(); next !== undefined && next.indent >= indent; next = this.peek()) {
      if (next.indent > indent) {
        this.position++;
        continue;
      }
      const key = keyPattern.exec(next.text);
      if (key === null) break;
      this.position++;
      const name = key[1] !== undefined ? unescape(key[1]) : key[2] !== undefined ? key[2].replaceAll("''", "'") : key[3]!.trimEnd();
      entries.push({ key: name, line: next.line, value: this.inline(next.text.slice(key[0].length), indent, next.line, true) });
    }
    return { kind: 'map', line, entries };
  }

  /** The value written after `key:` or `- `; `owner` is the indent its continuation lines must exceed. */
  private inline(text: string, owner: number, line: number, mapValue: boolean): YamlNode {
    let rest = text.trim();
    let anchor: string | undefined;
    for (let property = propertyPattern.exec(rest); property !== null && rest !== ''; property = propertyPattern.exec(rest)) {
      if (property[1] === '&') anchor = property[2];
      rest = rest.slice(property[0].length);
    }
    const node = this.value(rest, owner, line, mapValue);
    if (anchor) this.anchors.set(anchor, node);
    return node;
  }

  private value(text: string, owner: number, line: number, mapValue: boolean): YamlNode {
    if (text === '' || text.startsWith('#')) return this.nested(owner, line, mapValue);
    const alias = /^\*(\S+)(?:\s+#.*)?$/.exec(text);
    if (alias) return this.anchors.get(alias[1]!) ?? scalar(text, line, [{ text, line }]);
    if (/^[|>](?:[1-9][+-]?|[+-][1-9]?)?(?:\s+#.*)?$/.test(text)) return this.block(text, owner, line);
    if (text.startsWith('[') || text.startsWith('{')) return this.flow(text, owner, line);
    if (text.startsWith('"') || text.startsWith("'")) return this.quoted(text, owner, line);
    return this.plain(text, owner, line);
  }

  private nested(owner: number, line: number, mapValue: boolean): YamlNode {
    const next = this.peek();
    if (next !== undefined && next.indent > owner) return this.node(owner) ?? scalar('', line);
    // A sequence may sit at the same indent as the key that owns it.
    if (mapValue && next !== undefined && next.indent === owner && isItem(next.text)) return this.sequence(owner, next.line);
    return scalar('', line);
  }

  private block(header: string, owner: number, line: number): Scalar {
    const explicit = Number(/[1-9]/.exec(header)?.[0] ?? 0);
    let indent = explicit > 0 ? Math.max(owner, 0) + explicit : undefined;
    const fragments: Fragment[] = [];
    let last = -1;
    for (let index = this.position; index < this.lines.length; index++) {
      const raw = this.lines[index]!;
      if (raw.trim() === '') continue;
      const depth = indentOf(raw);
      if (indent === undefined && depth > owner) indent = depth;
      if (indent === undefined || depth < indent) break;
      if (last >= 0) for (let blank = last + 1; blank < index; blank++) fragments.push({ text: '', line: blank + 1 });
      fragments.push({ text: raw.slice(indent), line: index + 1 });
      last = index;
    }
    if (last >= 0) this.position = last + 1;
    const joined = fragments.map(fragment => fragment.text).join('\n');
    return scalar(header.startsWith('|') ? joined : joined.replace(/([^\n])\n(?=\S)/g, '$1 '), line, fragments);
  }

  private plain(text: string, owner: number, line: number): Scalar {
    const first = uncomment(text);
    const fragments: Fragment[] = [{ text: first.text, line }];
    for (let ended = first.commented; !ended;) {
      let index = this.position;
      while (index < this.lines.length && this.lines[index]!.trim() === '') index++;
      const raw = this.lines[index];
      if (raw === undefined || indentOf(raw) <= owner || raw.trim().startsWith('#')) break;
      const next = uncomment(raw.trim());
      fragments.push({ text: next.text, line: index + 1 });
      this.position = index + 1;
      ended = next.commented;
    }
    return scalar(fragments.map(fragment => fragment.text).join(' '), line, fragments);
  }

  private quoted(text: string, owner: number, line: number): Scalar {
    const quote = text[0]!;
    const fragments: Fragment[] = [{ text, line }];
    let source = text.slice(1);
    let close = closing(source, quote);
    while (close < 0 && this.position < this.lines.length) {
      const raw = this.lines[this.position]!;
      if (raw.trim() !== '' && indentOf(raw) <= owner) break;
      this.position++;
      fragments.push({ text: raw.trim(), line: this.position });
      source += `\n${raw.trim()}`;
      close = closing(source, quote);
    }
    return scalar(cook(close < 0 ? source : source.slice(0, close), quote), line, fragments);
  }

  private flow(text: string, owner: number, line: number): YamlNode {
    let source = text;
    while (!balanced(source) && this.position < this.lines.length) {
      const raw = this.lines[this.position]!;
      if (raw.trim() !== '' && indentOf(raw) <= owner) break;
      source += `\n${raw}`;
      this.position++;
    }
    return new FlowReader(source, line).read();
  }
}

/** Reads one flow collection such as `[push, pull_request]` or `{ persist-credentials: false }`. */
class FlowReader {
  private index = 0;

  constructor(private readonly source: string, private readonly line: number) {}

  read(): YamlNode {
    return this.node();
  }

  private lineAt(index: number): number {
    let line = this.line;
    for (let newline = this.source.indexOf('\n'); newline >= 0 && newline < index; newline = this.source.indexOf('\n', newline + 1)) line++;
    return line;
  }

  private space(): void {
    while (this.index < this.source.length) {
      const char = this.source[this.index]!;
      if (startsComment(this.source, this.index)) {
        const newline = this.source.indexOf('\n', this.index);
        this.index = newline < 0 ? this.source.length : newline;
      } else if (/\s/.test(char)) this.index++;
      else break;
    }
  }

  private node(): YamlNode {
    this.space();
    const line = this.lineAt(this.index);
    const char = this.source[this.index];
    if (char === '[') return this.sequence(line);
    if (char === '{') return this.mapping(line);
    if (char === '"' || char === "'") return this.quoted(line);
    return this.plain(line);
  }

  private sequence(line: number): Sequence {
    const items: YamlNode[] = [];
    this.index++;
    while (this.hasEntry(']')) {
      const start = this.index;
      items.push(this.node());
      if (this.index === start) this.index++;
    }
    return { kind: 'list', line, items };
  }

  private mapping(line: number): Mapping {
    const entries: Entry[] = [];
    this.index++;
    while (this.hasEntry('}')) {
      const start = this.index;
      const key = this.node();
      entries.push({ key: textOf(key) ?? '', line: key.line, value: this.mappingValue(key.line) });
      if (this.index === start) this.index++;
    }
    return { kind: 'map', line, entries };
  }

  private hasEntry(end: string): boolean {
    this.space();
    while (this.source[this.index] === ',') {
      this.index++;
      this.space();
    }
    if (this.source[this.index] !== end) return this.index < this.source.length;
    this.index++;
    return false;
  }

  private mappingValue(line: number): YamlNode {
    this.space();
    if (this.source[this.index] !== ':') return scalar('', line);
    this.index++;
    this.space();
    const next = this.source[this.index];
    return next === undefined || next === ',' || next === '}' ? scalar('', line) : this.node();
  }

  private quoted(line: number): Scalar {
    const quote = this.source[this.index]!;
    const close = closing(this.source.slice(this.index + 1), quote);
    const end = close < 0 ? this.source.length : this.index + 1 + close;
    const raw = this.source.slice(this.index, end + 1);
    const body = this.source.slice(this.index + 1, end);
    this.index = Math.min(end + 1, this.source.length);
    return scalar(cook(body, quote), line, [{ text: raw, line }]);
  }

  private plain(line: number): Scalar {
    const start = this.index;
    let end = start;
    while (this.index < this.source.length) {
      // Expressions are kept whole even when they are not quoted, although their braces end a plain scalar in YAML.
      if (this.source.startsWith('${{', this.index)) {
        const close = this.source.indexOf('}}', this.index + 3);
        this.index = close < 0 ? this.source.length : close + 2;
        end = this.index;
        continue;
      }
      const char = this.source[this.index]!;
      const next = this.source[this.index + 1];
      if (',[]{}'.includes(char) || (char === ':' && (next === undefined || /[\s,[\]{}]/.test(next)))
        || (char === '#' && /\s/.test(this.source[this.index - 1] ?? ' '))) break;
      this.index++;
      if (!/\s/.test(char)) end = this.index;
    }
    const raw = this.source.slice(start, end);
    return scalar(raw.replace(/\s*\n\s*/g, ' '), line, [{ text: raw, line }]);
  }
}

function uncomment(text: string): { readonly text: string; readonly commented: boolean } {
  const comment = /(?:^|[ \t])#/.exec(text);
  return comment ? { text: text.slice(0, comment.index).trimEnd(), commented: true } : { text: text.trimEnd(), commented: false };
}

function startsComment(source: string, index: number): boolean {
  return source[index] === '#' && (index === 0 || /\s/.test(source[index - 1]!));
}

function opensQuotedScalar(source: string, index: number, char: string): boolean {
  return (char === '"' || char === "'") && /(?:^|[[{,:])$/.test(source.slice(0, index).trimEnd());
}

/** The index of the quote that closes a scalar whose opening quote precedes `source`, or -1. */
function closing(source: string, quote: string): number {
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (quote === '"' && char === '\\') index++;
    else if (char === quote) {
      if (quote === "'" && source[index + 1] === "'") index++;
      else return index;
    }
  }
  return -1;
}

function balanced(source: string): boolean {
  let depth = 0;
  for (let index = 0; index < source.length; index++) {
    const char = source[index]!;
    if (opensQuotedScalar(source, index, char)) {
      const close = closing(source.slice(index + 1), char);
      if (close < 0) return false;
      index += close + 1;
      continue;
    }
    if (startsComment(source, index)) {
      index = source.indexOf('\n', index);
      if (index < 0) break;
      continue;
    }
    depth += Number('[{'.includes(char)) - Number(']}'.includes(char));
  }
  return depth <= 0;
}

const escapes: Readonly<Record<string, string>> = {
  '0': '\0', a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r', e: '\x1b', N: '\x85', _: '\xa0', L: ' ', P: ' ',
};

/** The value of a quoted scalar body: line breaks fold to spaces, double-quoted escapes are decoded. */
function cook(body: string, quote: string): string {
  const folded = body.replace(/[ \t]*\n[ \t]*/g, ' ');
  return quote === '"' ? unescape(folded) : folded.replaceAll("''", "'");
}

function unescape(text: string): string {
  return text.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|[\s\S])/g, (_, code: string) => {
    if (code.length === 1) return escapes[code] ?? code;
    const point = parseInt(code.slice(1), 16);
    return point <= 0x10ffff ? String.fromCodePoint(point) : code;
  });
}

export function readYaml(text: string): YamlNode {
  return new YamlReader(text).read();
}
