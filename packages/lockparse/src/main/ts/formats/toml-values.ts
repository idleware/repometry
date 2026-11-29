import { isSymbol, tomlKey } from './toml-statements.js';
import type { TomlToken } from './toml-statements.js';

interface OtherScalar {
  readonly raw: string;
}

export type TomlValue = string | boolean | OtherScalar | TomlValue[] | TomlObject;
export type TomlObject = Map<string, TomlValue>;

export function assignment(tokens: readonly TomlToken[]): [readonly string[], TomlValue] {
  const boundary = tokens.findIndex(token => isSymbol(token, '='));
  if (boundary < 1) throw malformed();
  const path = tomlKey(tokens.slice(0, boundary));
  const reader = new ValueReader(tokens, boundary + 1);
  const value = reader.read();
  if (!reader.atEnd()) throw malformed();
  return [path, value];
}

export function writeValue(parent: TomlObject, name: string, value: TomlValue): void {
  if (parent.has(name)) throw new Error('Duplicate TOML key: ' + name);
  parent.set(name, value);
}

export function field(object: TomlValue | undefined, key: string): TomlValue | undefined {
  return object instanceof Map ? object.get(key) : undefined;
}

export function textField(object: TomlValue | undefined, name: string): string | undefined {
  const value = field(object, name);
  return typeof value === 'string' ? value : undefined;
}

export function object(value: TomlValue | undefined): TomlObject | undefined {
  return value instanceof Map ? value : undefined;
}

function malformed(): Error {
  return new Error('Invalid TOML value');
}

class ValueReader {
  constructor(private readonly tokens: readonly TomlToken[], private position: number) {}

  atEnd(): boolean {
    return this.position === this.tokens.length;
  }

  read(): TomlValue {
    const token = this.tokens[this.position++];
    if (isSymbol(token, '[')) return this.list();
    if (isSymbol(token, '{')) return this.table();
    if (token?.kind === 'text') return token.value;
    if (token?.kind === 'bare') return this.atom(token.value);
    throw malformed();
  }

  private list(): TomlValue[] {
    const rows: TomlValue[] = [];
    while (!this.take(']')) {
      rows.push(this.read());
      if (this.take(']')) return rows;
      this.require(',');
    }
    return rows;
  }

  private table(): TomlObject {
    const fields: TomlObject = new Map();
    if (this.take('}')) return fields;
    for (;;) {
      const start = this.position;
      while (!this.atEnd() && !isSymbol(this.tokens[this.position], '=')) this.position++;
      const keys = tomlKey(this.tokens.slice(start, this.position));
      this.require('=');
      let destination = fields;
      for (const key of keys.slice(0, -1)) {
        const existing = destination.get(key);
        if (existing !== undefined && !(existing instanceof Map)) throw malformed();
        const child = existing ?? new Map<string, TomlValue>();
        destination.set(key, child);
        destination = child;
      }
      writeValue(destination, keys.at(-1)!, this.read());
      if (this.take('}')) return fields;
      this.require(',');
    }
  }

  private atom(initial: string): TomlValue {
    if (initial === 'true' || initial === 'false') return initial === 'true';
    const start = this.position - 1;
    while (this.moreAtom()) this.position++;
    return { raw: this.tokens.slice(start, this.position).map(token => token.value).join('') };
  }

  private moreAtom(): boolean {
    const next = this.tokens[this.position];
    return next?.kind === 'bare' || isSymbol(next, '.');
  }

  private take(symbol: string): boolean {
    if (!isSymbol(this.tokens[this.position], symbol)) return false;
    this.position++;
    return true;
  }

  private require(symbol: string): void {
    if (!this.take(symbol)) throw malformed();
  }
}
