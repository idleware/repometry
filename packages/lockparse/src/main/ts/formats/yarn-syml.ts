import { readLines } from './lines.js';

/** A value of the YAML subset Yarn Berry writes to `yarn.lock`, with 1-based line spans. */
export interface SymlNode {
  readonly value: string | ReadonlyMap<string, SymlNode>;
  readonly line: number;
  endLine: number;
}

const depthLimit = 8;

function quotedEnd(text: string, start: number, line: number): number {
  for (let index = start + 1; index < text.length; index++) {
    if (text[index] === '\\') index++;
    else if (text[index] === '"') return index;
  }
  throw new Error('Unterminated string on line ' + line);
}

function quoted(text: string, line: number): string {
  const value: unknown = JSON.parse(text);
  if (typeof value !== 'string') throw new Error('Invalid string on line ' + line);
  return value;
}

/** Read a scalar: a JSON-quoted string or the bare rest of the line. */
function scalar(text: string, line: number): string {
  if (!text.startsWith('"')) return text;
  const end = quotedEnd(text, 0, line);
  if (text.slice(end + 1).trim() !== '') throw new Error('Unexpected text after string on line ' + line);
  return quoted(text.slice(0, end + 1), line);
}

/** Split `key: value`, `key:` or `"key": value`; the value is undefined for a block. */
function keyValue(text: string, line: number): { readonly key: string; readonly value?: string } {
  let key: string;
  let rest: string;
  if (text.startsWith('"')) {
    const end = quotedEnd(text, 0, line);
    key = quoted(text.slice(0, end + 1), line);
    rest = text.slice(end + 1);
    if (!rest.startsWith(':')) throw new Error('Expected ":" on line ' + line);
  } else {
    const colon = text.search(/:(?: |$)/);
    if (colon <= 0) throw new Error('Expected a key on line ' + line);
    key = text.slice(0, colon).trimEnd();
    rest = text.slice(colon);
  }
  const value = rest.slice(1).trim();
  return value === '' ? { key } : { key, value: scalar(value, line) };
}

interface Reader {
  readonly stack: { readonly map: Map<string, SymlNode>; readonly node?: SymlNode }[];
  pendingKey?: { readonly key: string; readonly line: number; readonly depth: number };
  opened: boolean;
}

function depthOf(reader: Reader, raw: string, body: string, line: number): number {
  const indent = raw.length - body.length;
  if (raw.slice(0, indent).includes('\t') || indent % 2 !== 0) throw new Error('Invalid indentation on line ' + line);
  const depth = indent / 2;
  if (depth >= depthLimit) throw new Error('Nesting is too deep on line ' + line);
  const top = reader.stack.length - 1;
  if (depth > top || (reader.opened && depth !== top)) throw new Error('Unexpected indentation on line ' + line);
  return depth;
}

/** The key and value of a line; undefined for a `? key` line, whose value follows. */
function entryOf(reader: Reader, body: string, line: number, depth: number): { readonly key: string; readonly value?: string } | undefined {
  const pending = reader.pendingKey;
  if (pending !== undefined) {
    if (pending.depth !== depth || !(body === ':' || body.startsWith(': '))) throw new Error('Expected ":" on line ' + line);
    const rest = body.slice(1).trim();
    return rest === '' ? { key: pending.key } : { key: pending.key, value: scalar(rest, line) };
  }
  if (body !== '?' && !body.startsWith('? ')) return keyValue(body, line);
  reader.pendingKey = { key: scalar(body.slice(1).trim(), line), line, depth };
  return undefined;
}

function readLine(reader: Reader, raw: string, line: number): void {
  const body = raw.trimStart();
  if (body === '' || body.startsWith('#')) return;
  const depth = depthOf(reader, raw, body, line);
  const stack = reader.stack;
  stack.length = depth + 1;
  reader.opened = false;
  for (const { node } of stack) if (node) node.endLine = line;
  const entry = entryOf(reader, body, line, depth);
  if (entry === undefined) return;
  const start = reader.pendingKey?.line ?? line;
  reader.pendingKey = undefined;
  const map = stack[depth]!.map;
  if (map.has(entry.key)) throw new Error('Duplicate key on line ' + line);
  if (entry.value !== undefined) {
    map.set(entry.key, { value: entry.value, line: start, endLine: line });
    return;
  }
  const child = new Map<string, SymlNode>();
  const node: SymlNode = { value: child, line: start, endLine: line };
  map.set(entry.key, node);
  stack.push({ map: child, node });
  reader.opened = true;
}

/** Parse the two-space indented SYML that Yarn Berry writes, including `? key` explicit keys. */
export function readSyml(text: string): ReadonlyMap<string, SymlNode> {
  const top = new Map<string, SymlNode>();
  const reader: Reader = { stack: [{ map: top }], opened: false };
  for (const { text: raw, offset } of readLines(text)) readLine(reader, raw, offset + 1);
  if (reader.pendingKey !== undefined || reader.opened) throw new Error('Unexpected end of input');
  return top;
}
