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

/** Parse the two-space indented SYML that Yarn Berry writes, including `? key` explicit keys. */
export function readSyml(text: string): ReadonlyMap<string, SymlNode> {
  const top = new Map<string, SymlNode>();
  const stack: { readonly map: Map<string, SymlNode>; readonly node?: SymlNode }[] = [{ map: top }];
  let pendingKey: { readonly key: string; readonly line: number; readonly depth: number } | undefined;
  let opened = false;
  for (const { text: raw, offset } of readLines(text)) {
    const line = offset + 1;
    const body = raw.trimStart();
    if (body === '' || body.startsWith('#')) continue;
    const indent = raw.length - body.length;
    if (raw.slice(0, indent).includes('\t') || indent % 2 !== 0) throw new Error('Invalid indentation on line ' + line);
    const depth = indent / 2;
    if (depth >= depthLimit) throw new Error('Nesting is too deep on line ' + line);
    if (depth > stack.length - 1 || (opened && depth !== stack.length - 1)) throw new Error('Unexpected indentation on line ' + line);
    stack.length = depth + 1;
    opened = false;
    for (const { node } of stack) if (node) node.endLine = line;
    let key: string;
    let value: string | undefined;
    if (pendingKey !== undefined) {
      if (pendingKey.depth !== depth || !(body === ':' || body.startsWith(': '))) throw new Error('Expected ":" on line ' + line);
      key = pendingKey.key;
      const rest = body.slice(1).trim();
      value = rest === '' ? undefined : scalar(rest, line);
    } else if (body === '?' || body.startsWith('? ')) {
      const rest = body.slice(1).trim();
      pendingKey = { key: scalar(rest, line), line, depth };
      continue;
    } else {
      ({ key, value } = keyValue(body, line));
    }
    const start = pendingKey?.line ?? line;
    pendingKey = undefined;
    const map = stack[depth]!.map;
    if (map.has(key)) throw new Error('Duplicate key on line ' + line);
    if (value === undefined) {
      const child = new Map<string, SymlNode>();
      const node: SymlNode = { value: child, line: start, endLine: line };
      map.set(key, node);
      stack.push({ map: child, node });
      opened = true;
    } else {
      map.set(key, { value, line: start, endLine: line });
    }
  }
  if (pendingKey !== undefined || opened) throw new Error('Unexpected end of input');
  return top;
}
