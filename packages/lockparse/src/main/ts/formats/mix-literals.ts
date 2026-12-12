interface Token {
  readonly type: 'word' | 'string' | 'symbol' | 'eof';
  readonly value: string;
  readonly line: number;
}

type Scalar = { readonly type: 'atom' | 'string' | 'literal'; readonly value: string };
type Composite = { readonly type: 'list' | 'tuple' | 'map'; readonly values: readonly Term[] };
type Pair = { readonly type: 'pair'; readonly key: Scalar; readonly value: Term };
export type Term = Scalar | Composite | Pair;

interface Entry {
  readonly key: string;
  readonly value: Composite;
  readonly line: number;
  readonly endLine: number;
}

const operator = new Set(['{', '}', '[', ']', ':', ',']);
const collections = new Map<string, readonly [string, Composite['type']]>([['{', ['}', 'tuple']], ['[', [']', 'list']], ['%{', ['}', 'map']]]);
const word = /(?:[A-Za-z_][A-Za-z0-9_!?@]*|-?\d+(?:\.\d+)?)/y;
const quoted = /"(?:[^"\\\r\n]|\\[^\r\n])*"/y;

export function readMixLiterals(text: string): Entry[] {
  const parser = new Reader(text);
  return parser.entries();
}

class Reader {
  private offset = 0;
  private line = 1;
  private token: Token;

  constructor(private readonly text: string) {
    this.token = this.read();
  }

  entries(): Entry[] {
    this.expect('%{');
    const entries: Entry[] = [];
    while (!this.take('}')) {
      const line = this.token.line;
      const label = this.term(0);
      if (label.type !== 'pair' || label.value.type !== 'tuple') throw this.invalid();
      entries.push({ key: label.key.value, value: label.value, line, endLine: this.lastLine });
      if (!this.take(',')) {
        this.expect('}');
        break;
      }
    }
    if (this.token.type !== 'eof') throw this.invalid();
    return entries;
  }

  private lastLine = 1;

  private term(depth: number): Term {
    if (depth > 64) throw new Error('Mix lock nesting is too deep');
    const label = this.token;
    if (label.type === 'symbol' && collections.has(label.value)) return this.collection(label.value, depth);
    const scalar = this.scalar();
    if (this.take(':') || this.take('=>')) {
      if (scalar.type === 'literal') throw this.invalid();
      return { type: 'pair', key: scalar, value: this.term(depth + 1) };
    }
    if (label.type === 'word' && scalar.type === 'atom') throw this.invalid();
    return scalar;
  }

  private scalar(): Scalar {
    const before = this.token;
    if (this.take(':')) {
      const next = this.advance();
      if (next.type !== 'word' && next.type !== 'string') throw this.invalid();
      return { type: 'atom', value: next.value };
    }
    this.advance();
    if (before.type === 'string') return { type: 'string', value: before.value };
    if (before.type === 'word') {
      const literal = /^(?:true|false|nil|-?\d+(?:\.\d+)?)$/.test(before.value);
      return { type: literal ? 'literal' : 'atom', value: before.value };
    }
    throw this.invalid();
  }

  private collection(opening: string, depth: number): Composite {
    this.expect(opening);
    const [end, type] = collections.get(opening)!;
    const values: Term[] = [];
    while (!this.take(end)) {
      values.push(this.term(depth + 1));
      if (!this.take(',')) {
        this.expect(end);
        break;
      }
    }
    return { type, values };
  }

  private take(value: string): boolean {
    if (this.token.type !== 'symbol' || this.token.value !== value) return false;
    this.advance();
    return true;
  }

  private expect(value: string): void {
    if (!this.take(value)) throw this.invalid();
  }

  private advance(): Token {
    const before = this.token;
    this.lastLine = before.line;
    this.token = this.read();
    return before;
  }

  private invalid(): Error {
    return new Error('Invalid literal mix.lock near line ' + this.token.line);
  }

  private read(): Token {
    this.skip();
    const line = this.line;
    if (this.offset === this.text.length) return { type: 'eof', value: '', line };
    const char = this.text[this.offset]!;
    const pair = this.text.slice(this.offset, this.offset + 2);
    if (pair === '%{' || pair === '=>') {
      this.offset += 2;
      return { type: 'symbol', value: pair, line };
    }
    if (operator.has(char)) {
      this.offset++;
      return { type: 'symbol', value: char, line };
    }
    const pattern = char === '"' ? quoted : word;
    pattern.lastIndex = this.offset;
    const found = pattern.exec(this.text);
    if (found === null) throw new Error('Unsupported mix.lock token on line ' + line);
    this.offset = pattern.lastIndex;
    const raw = found[0];
    return char === '"'
      ? { type: 'string', value: JSON.parse(raw.replace(/\\(?:#|.)/g, escape => escape === '\\#' ? '#' : escape)) as string, line }
      : { type: 'word', value: raw, line };
  }

  private skip(): void {
    while (this.offset < this.text.length) {
      const char = this.text[this.offset]!;
      if (char === '\n') this.line++;
      if (char === '#') {
        const next = this.text.indexOf('\n', this.offset);
        this.offset = next < 0 ? this.text.length : next;
      } else if (/\s/.test(char)) this.offset++;
      else return;
    }
  }
}
