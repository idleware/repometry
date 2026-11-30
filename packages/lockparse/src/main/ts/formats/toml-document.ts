import { isSymbol, tomlKey, tomlRecords } from './toml-statements.js';
import type { TomlStatement } from './toml-statements.js';
import { assignment, writeValue } from './toml-values.js';
import type { TomlObject, TomlValue } from './toml-values.js';

interface Span {
  readonly line: number;
  endLine: number;
}

export interface TomlDocument {
  readonly root: TomlObject;
  readonly spans: WeakMap<TomlObject, Span>;
}

export function readTomlDocument(text: string): TomlDocument {
  const document = new Document();
  for (const statement of tomlRecords(text)) document.read(statement);
  return { root: document.root, spans: document.spans };
}

export function readTomlTable(text: string, name: string): ReadonlyMap<string, unknown> | undefined {
  const value = readTomlDocument(text).root.get(name);
  return value instanceof Map ? value : undefined;
}

class Document {
  readonly root: TomlObject = new Map();
  readonly spans = new WeakMap<TomlObject, Span>();
  private readonly parents = new WeakMap<TomlObject, TomlObject>();
  private readonly arrays = new WeakSet<TomlValue[]>();
  private readonly explicit = new WeakSet<TomlObject>();
  private current = this.root;

  read({ tokens, line, endLine }: TomlStatement): void {
    if (isSymbol(tokens[0], '[')) {
      const array = isSymbol(tokens[1], '[');
      const width = array ? 2 : 1;
      const keys = tomlKey(tokens.slice(width, -width));
      const path = this.path(this.root, keys.slice(0, -1));
      const name = keys.at(-1)!;
      this.current = array ? this.arrayTable(path, name) : this.table(path, name);
      if (this.explicit.has(this.current)) throw new Error('Duplicate TOML table: ' + keys.join('.'));
      this.explicit.add(this.current);
      this.spans.set(this.current, { line, endLine });
      this.extend(this.current, endLine);
    } else {
      const [keys, value] = assignment(tokens);
      const path = this.path(this.current, keys.slice(0, -1));
      writeValue(path, keys.at(-1)!, value);
      this.extend(path, endLine);
    }
  }

  private path(start: TomlObject, keys: readonly string[]): TomlObject {
    return keys.reduce((parent, key) => this.table(parent, key), start);
  }

  private arrayTable(parent: TomlObject, key: string): TomlObject {
    const before = parent.get(key);
    const row: TomlObject = new Map();
    this.parents.set(row, parent);
    if (before === undefined) {
      const rows = [row];
      this.arrays.add(rows);
      parent.set(key, rows);
    } else if (Array.isArray(before) && this.arrays.has(before)) {
      before.push(row);
    } else throw new Error('Invalid TOML array table: ' + key);
    return row;
  }

  private table(parent: TomlObject, key: string): TomlObject {
    const before = parent.get(key);
    if (before instanceof Map && this.parents.has(before)) return before;
    if (Array.isArray(before) && this.arrays.has(before)) return before.at(-1) as TomlObject;
    if (before !== undefined) throw new Error('Invalid TOML table: ' + key);
    const row: TomlObject = new Map();
    parent.set(key, row);
    this.parents.set(row, parent);
    return row;
  }

  private extend(start: TomlObject, endLine: number): void {
    let row: TomlObject | undefined = start;
    while (row !== undefined) {
      const span = this.spans.get(row);
      if (span !== undefined) span.endLine = endLine;
      row = this.parents.get(row);
    }
  }
}
