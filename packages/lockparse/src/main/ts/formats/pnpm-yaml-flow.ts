import type { YamlMap, YamlValue } from './pnpm-yaml.js';

export const nestingLimit = 64;

const escapes = new Map([['0', '\0'], ['a', '\x07'], ['b', '\b'], ['t', '\t'], ['\t', '\t'], ['n', '\n'], ['v', '\v'],
  ['f', '\f'], ['r', '\r'], ['e', '\x1b'], [' ', ' '], ['"', '"'], ['/', '/'], ['\\', '\\'], ['N', '\x85'], ['_', '\xa0'],
  ['L', '\u2028'], ['P', '\u2029']]);
const hexWidths = new Map([['x', 2], ['u', 4], ['U', 8]]);

/** Reads a flow collection or a quoted scalar from one gathered source text. */
export class Flow {
  position = 0;

  constructor(private readonly source: string) {}

  node(depth: number): YamlValue {
    if (depth > nestingLimit) throw new Error('YAML nesting is too deep');
    this.space();
    switch (this.source[this.position]) {
      case '{': return this.map(depth);
      case '[': return this.list(depth);
      case '\'': case '"': return this.quoted();
    }
    return this.plain();
  }

  finish(end: number): void {
    if (this.position !== end) throw new Error('Malformed YAML flow node');
    const rest = this.source.slice(end);
    if (rest.trim() !== '' && !/^\s+#/.test(rest)) throw new Error('Unexpected text after a YAML flow node');
  }

  quoted(): string {
    const quote = this.source[this.position++]!;
    let value = '';
    for (;;) {
      const char = this.source[this.position++];
      if (char === undefined) throw new Error('Unterminated YAML quoted scalar');
      if (char === quote && !this.doubled(char)) return value;
      value = char === '\n' ? this.folded(value) : value + this.character(char, quote);
    }
  }

  private plain(): string | null {
    if (/[&*!%@`]/.test(this.source[this.position] ?? '')) throw new Error('Unsupported YAML node property');
    const start = this.position;
    while (this.position < this.source.length && !this.endsPlain()) this.position++;
    const value = this.source.slice(start, this.position).replace(/\s*\n\s*/g, ' ').trim();
    return value === '' ? null : value;
  }

  /** A plain scalar ends at a flow indicator, or at a colon before a space or an indicator. */
  private endsPlain(): boolean {
    const char = this.source[this.position]!;
    return /[,[\]{}]/.test(char) || char === ':' && /[\s,[\]{}]/.test(this.source[this.position + 1] ?? ' ');
  }

  /** A doubled single quote stands for one: take the second. */
  private doubled(char: string): boolean {
    if (char !== '\'' || this.source[this.position] !== '\'') return false;
    this.position++;
    return true;
  }

  /** A line break folds into a space, or into the empty lines it spans. */
  private folded(value: string): string {
    const breaks = this.breaks();
    return value.replace(/[ \t]+$/, '') + (breaks === 0 ? ' ' : '\n'.repeat(breaks));
  }

  /** Step over white space up to the next line's text and count the line breaks in it. */
  private breaks(): number {
    let breaks = 0;
    while (/\s/.test(this.source[this.position] ?? '')) {
      if (this.source[this.position] === '\n') breaks++;
      this.position++;
    }
    return breaks;
  }

  private character(char: string, quote: string): string {
    return char === '\\' && quote === '"' ? this.escape() : char;
  }

  private escape(): string {
    const char = this.source[this.position++] ?? '';
    // An escaped line break joins the lines; only the empty lines after it stay, as line feeds.
    if (char === '\n') return '\n'.repeat(this.breaks());
    const simple = escapes.get(char);
    if (simple !== undefined) return simple;
    const width = hexWidths.get(char) ?? 0;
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
      const value = this.mapValue(depth);
      if (map.has(key)) throw new Error('Duplicate YAML mapping key');
      map.set(key, value);
      this.separator('}', 'mapping');
    }
    this.position++;
    return map;
  }

  private mapValue(depth: number): YamlValue {
    if (this.source[this.position] !== ':') return null;
    this.position++;
    const value = this.node(depth + 1);
    this.space();
    return value;
  }

  private list(depth: number): YamlValue[] {
    const items: YamlValue[] = [];
    this.position++;
    for (this.space(); this.source[this.position] !== ']'; this.space()) {
      items.push(this.node(depth + 1));
      this.space();
      this.separator(']', 'sequence');
    }
    this.position++;
    return items;
  }

  /** Step over the comma after an item, or stop at the closing bracket. */
  private separator(close: string, what: string): void {
    if (this.source[this.position] === ',') this.position++;
    else if (this.source[this.position] !== close) throw new Error(`Malformed YAML flow ${what}`);
  }

  private space(): void {
    while (/\s/.test(this.source[this.position] ?? '')) this.position++;
  }
}
