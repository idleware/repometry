import { scalar, textOf, type Entry, type Mapping, type Scalar, type Sequence, type YamlNode } from './actions-yaml-node.js';
import { closing, cook, startsComment } from './actions-yaml-scalar.js';

/** Reads one flow collection such as `[push, pull_request]` or `{ persist-credentials: false }`. */
export class FlowReader {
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
      if (endsPlainScalar(this.source, this.index, char)) break;
      this.index++;
      if (!/\s/.test(char)) end = this.index;
    }
    const raw = this.source.slice(start, end);
    return scalar(raw.replace(/\s*\n\s*/g, ' '), line, [{ text: raw, line }]);
  }
}

function endsPlainScalar(source: string, index: number, char: string): boolean {
  if (',[]{}'.includes(char)) return true;
  if (char === '#') return startsComment(source, index);
  if (char !== ':') return false;
  const next = source[index + 1];
  return next === undefined || /[\s,[\]{}]/.test(next);
}
