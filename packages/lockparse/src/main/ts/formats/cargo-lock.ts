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

const headerPattern = /^\[(\[)?([\w.]+)\](\])?[ \t]*(?:#.*)?$/;

interface Reader {
  readonly sections: SectionFields[];
  readonly top: SectionFields;
  readonly metadata: SectionFields;
  root?: SectionFields;
  current: SectionFields;
  sawMetadata: boolean;
}

export function readCargoLock(text: string): CargoLock {
  const lines = readLines(text);
  const top = section(1);
  const reader: Reader = { sections: [], top, metadata: section(1), current: top, sawMetadata: false };
  for (const { text: row, offset } of lines) readRow(reader, lines, row.trim(), offset);
  const version = top.fields.get('version');
  if (top.fields.size !== Number(version !== undefined) || !supportedVersion(version)) throw new Error('Unsupported Cargo.lock version');
  if (reader.sections.length === 0 && reader.root === undefined) throw new Error('Cargo.lock has no package records');
  return { packages: reader.sections, root: reader.root, metadata: reader.metadata.fields };
}

function supportedVersion(version: Value | undefined): boolean {
  return version === undefined || (typeof version === 'number' && !(version < 1 || version > 4));
}

function readRow(reader: Reader, lines: Iterator<Line>, line: string, offset: number): void {
  if (blank.test(line)) return;
  const header = headerPattern.exec(line);
  if (header) return openSection(reader, header, offset);
  const field = assignment.exec(line);
  if (!field) throw malformed(offset);
  const key = decodeKey(field[1]!);
  const current = reader.current;
  if (current.fields.has(key)) throw malformed(offset);
  const item = value(lines, line.slice(field[0].length), offset, current === reader.top && key === 'version');
  current.fields.set(key, item.data);
  current.endLine = item.offset + 1;
}

function openSection(reader: Reader, header: RegExpExecArray, offset: number): void {
  const array = Boolean(header[1]);
  if (array !== Boolean(header[3])) throw malformed(offset);
  const kind = array ? '[' + header[2] + ']' : header[2];
  if (kind === '[package]') reader.sections.push(reader.current = section(offset + 1));
  else if (kind === '[patch.unused]') reader.current = section(offset + 1);
  else if (kind === 'root' && reader.root === undefined) reader.root = reader.current = section(offset + 1);
  else if (kind === 'metadata' && !reader.sawMetadata) {
    reader.sawMetadata = true;
    reader.current = reader.metadata;
  } else throw malformed(offset);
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
  const list: List = { data: [], expectItem: true };
  let current: IteratorResult<Line> = { done: false, value: { text: first, offset: start } };
  while (!current.done) {
    const { text, offset } = current.value;
    if (scanList(list, text, offset)) return { data: list.data, offset };
    current = lines.next();
  }
  throw malformed(start);
}

interface List {
  readonly data: string[];
  expectItem: boolean;
}

/** Read the items and commas of one line of a string list; true at its closing bracket. */
function scanList(list: List, text: string, offset: number): boolean {
  let position = 0;
  while (position < text.length) {
    const token = text[position]!;
    if (token === ' ' || token === '\t') position++;
    else if (token === '#') return false;
    else if (token === ']' && blank.test(text.slice(position + 1))) return true;
    else {
      position = list.expectItem ? listItem(list.data, text, position, offset) : separator(token, position, offset);
      list.expectItem = !list.expectItem;
    }
  }
  return false;
}

function listItem(data: string[], text: string, position: number, offset: number): number {
  scalar.lastIndex = position;
  const item = scalar.exec(text);
  if (!item) throw malformed(offset);
  data.push(decodeString(item[0]));
  return scalar.lastIndex;
}

function separator(token: string, position: number, offset: number): number {
  if (token !== ',') throw malformed(offset);
  return position + 1;
}
