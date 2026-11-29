import { readLines } from './lines.js';
import type { Line } from './lines.js';

interface Position {
  readonly line: number;
  readonly endLine: number;
}

type Value = number | string | readonly string[];
interface TomlSection extends Position {
  readonly fields: ReadonlyMap<string, Value>;
}

interface SectionFields {
  readonly line: number;
  endLine: number;
  readonly fields: Map<string, Value>;
}

interface CargoLock {
  readonly packages: readonly TomlSection[];
  readonly root?: TomlSection;
  readonly metadata: ReadonlyMap<string, Value>;
}

const scalar = /(?:"(?:[^"\\\r\n]|\\.)*"|'[^'\r\n]*')/y;
const blank = /^(?:[ \t]*(?:#.*)?$)/;
const assignment = /^([A-Za-z0-9_-]+|"(?:[^"\\\r\n]|\\.)*"|'[^'\r\n]*')[ \t]*=[ \t]*/;

export function readCargoLock(text: string): CargoLock {
  const lines = readLines(text);
  const sections: SectionFields[] = [];
  const top = section(1);
  const metadata = section(1);
  let root: SectionFields | undefined;
  let current = top;
  let sawMetadata = false;
  for (const { text: row, offset } of lines) {
    const line = row.trim();
    if (blank.test(line)) continue;
    const header = /^\[(\[)?([\w.]+)\](\])?[ \t]*(?:#.*)?$/.exec(line);
    if (header) {
      if (Boolean(header[1]) !== Boolean(header[3])) throw malformed(offset);
      const kind = header[2];
      if (kind === 'package' && header[1]) {
        current = section(offset + 1);
        sections.push(current);
      } else if (kind === 'root' && !header[1] && root === undefined) {
        root = current = section(offset + 1);
      } else if (kind === 'metadata' && !header[1] && !sawMetadata) {
        sawMetadata = true;
        current = metadata;
      } else if (kind === 'patch.unused' && header[1]) {
        current = section(offset + 1);
      } else throw malformed(offset);
      continue;
    }

    const field = assignment.exec(line);
    if (!field) throw malformed(offset);
    const key = decodeKey(field[1]!);
    if (current.fields.has(key)) throw malformed(offset);
    const rest = line.slice(field[0].length);
    const item = value(lines, rest, offset, current === top && key === 'version');
    current.fields.set(key, item.data);
    current.endLine = item.offset + 1;
  }

  const version = top.fields.get('version');
  if (top.fields.size !== Number(version !== undefined) || (version !== undefined && (typeof version !== 'number' || version < 1 || version > 4))) {
    throw new Error('Unsupported Cargo.lock version');
  }
  if (sections.length === 0 && root === undefined) throw new Error('Cargo.lock has no package records');
  return { packages: sections, root, metadata: metadata.fields };
}

function section(line: number): SectionFields {
  return { line, endLine: line, fields: new Map() };
}

function malformed(offset: number): Error {
  return new Error('Invalid Cargo.lock entry on line ' + (offset + 1));
}

function decodeKey(key: string): string {
  return key.startsWith('"') || key.startsWith("'") ? decodeString(key) : key;
}

function decodeString(token: string): string {
  if (token.startsWith("'")) return token.slice(1, -1);
  // TOML also permits eight-digit Unicode escapes, unlike JSON.
  const escaped = token.replace(/\\(?:U([\da-fA-F]{8})|.)/g, (match, code: string | undefined) => {
    if (code === undefined) return match;
    const point = Number.parseInt(code, 16);
    if (point >= 0xd800 && point <= 0xdfff) throw new Error('Invalid Cargo.lock Unicode escape');
    return JSON.stringify(String.fromCodePoint(point)).slice(1, -1);
  });
  return JSON.parse(escaped) as string;
}

function value(lines: Iterator<Line>, rest: string, offset: number, integer: boolean): { data: Value; offset: number } {
  if (!integer && rest.startsWith('[')) return stringList(lines, rest.slice(1), offset);
  scalar.lastIndex = 0;
  const match = (integer ? /^\d+/ : scalar).exec(rest);
  if (!match || !blank.test(rest.slice(match[0].length))) throw malformed(offset);
  return { data: integer ? Number(match[0]) : decodeString(match[0]), offset };
}

function stringList(lines: Iterator<Line>, first: string, start: number): { data: readonly string[]; offset: number } {
  const data: string[] = [];
  let expectItem = true;
  let current: IteratorResult<Line> = { done: false, value: { text: first, offset: start } };
  while (!current.done) {
    const { text, offset } = current.value;
    let position = 0;
    while (position < text.length) {
      const token = text[position]!;
      if (token === ' ' || token === '\t') { position++; continue; }
      if (token === '#') break;
      if (token === ']' && blank.test(text.slice(position + 1))) return { data, offset };
      if (expectItem) {
        scalar.lastIndex = position;
        const item = scalar.exec(text);
        if (!item) throw malformed(offset);
        data.push(decodeString(item[0]));
        position = scalar.lastIndex;
      } else {
        if (token !== ',') throw malformed(offset);
        position++;
      }
      expectItem = !expectItem;
    }
    current = lines.next();
  }
  throw malformed(start);
}
