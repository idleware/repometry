import { readLines } from './lines.js';

export interface Block {
  readonly descriptors: readonly string[];
  readonly fields: Map<string, string>;
  readonly lists: Map<string, Map<string, string>>;
  readonly line: number;
  endLine: number;
}

function quotedEnd(text: string, line: number): number {
  for (let index = 1; index < text.length; index++) {
    if (text[index] === '\\') index++;
    else if (text[index] === '"') return index;
  }
  throw new Error('Unterminated string on line ' + line);
}

/** Read one leading token, quoted or bare, and return it with the rest of the text. */
function token(text: string, line: number, stop: RegExp): readonly [string, string] {
  if (text.startsWith('"')) {
    const end = quotedEnd(text, line);
    const value: unknown = JSON.parse(text.slice(0, end + 1));
    if (typeof value !== 'string') throw new Error('Invalid string on line ' + line);
    return [value, text.slice(end + 1)];
  }
  const end = text.search(stop);
  const value = end < 0 ? text : text.slice(0, end);
  if (value === '') throw new Error('Expected a value on line ' + line);
  return [value, end < 0 ? '' : text.slice(end)];
}

function readKeys(text: string, line: number): string[] {
  const keys: string[] = [];
  let rest = text;
  for (;;) {
    const [key, after] = token(rest.trimStart(), line, /\s*,/);
    keys.push(key);
    rest = after.trimStart();
    if (rest === '') return keys;
    if (!rest.startsWith(',')) throw new Error('Invalid entry key on line ' + line);
    rest = rest.slice(1);
  }
}

/** Split `key value` or `key:`; the value is undefined for a nested list. */
function readField(text: string, line: number): { readonly key: string; readonly value?: string } {
  const quotedKey = text.startsWith('"');
  const [raw, rest] = token(text, line, /\s/);
  const tail = rest.trim();
  if (!quotedKey && tail === '' && raw.length > 1 && raw.endsWith(':')) return { key: raw.slice(0, -1) };
  if (quotedKey && rest === ':') return { key: raw };
  if (!/^\s/.test(rest) || tail === '') throw new Error('Expected a value on line ' + line);
  const [value, after] = token(tail, line, /$/);
  if (after.trim() !== '') throw new Error('Unexpected text on line ' + line);
  return { key: raw, value };
}

interface Reader {
  readonly blocks: Block[];
  header: boolean;
  current?: Block;
  list?: Map<string, string>;
}

function indentOf(raw: string, body: string, line: number): number {
  const indent = raw.length - body.length;
  if (raw.slice(0, indent).includes('\t') || indent % 2 !== 0 || indent > 4) throw new Error('Invalid indentation on line ' + line);
  return indent;
}

function addField(reader: Reader, block: Block, key: string, value: string | undefined, line: number): void {
  if (block.fields.has(key) || block.lists.has(key)) throw new Error('Duplicate field on line ' + line);
  reader.list = undefined;
  if (value !== undefined) block.fields.set(key, value);
  else block.lists.set(key, reader.list = new Map());
}

function addItem(list: Map<string, string> | undefined, key: string, value: string | undefined, line: number): void {
  if (list === undefined || value === undefined || list.has(key)) throw new Error('Unexpected list item on line ' + line);
  list.set(key, value);
}

function readLine(reader: Reader, raw: string, line: number): void {
  const body = raw.trimStart();
  if (body === '') return;
  if (body.startsWith('#')) {
    if (/^#\s*yarn lockfile v1\s*$/.test(body)) reader.header = true;
    return;
  }
  const indent = indentOf(raw, body, line);
  const end = body.trimEnd();
  if (indent === 0) {
    if (!end.endsWith(':')) throw new Error('Expected an entry key on line ' + line);
    reader.current = { descriptors: readKeys(end.slice(0, -1), line), fields: new Map(), lists: new Map(), line, endLine: line };
    reader.blocks.push(reader.current);
    reader.list = undefined;
    return;
  }
  const current = reader.current;
  if (current === undefined) throw new Error('Unexpected indentation on line ' + line);
  current.endLine = line;
  const { key, value } = readField(end, line);
  if (indent === 2) addField(reader, current, key, value, line);
  else addItem(reader.list, key, value, line);
}

/** Parse the Yarn 1 lockfile grammar: entry keys at column 0, fields at two spaces, lists at four. */
export function readBlocks(text: string): { readonly blocks: readonly Block[]; readonly header: boolean } {
  const reader: Reader = { blocks: [], header: false };
  for (const { text: raw, offset } of readLines(text.startsWith('﻿') ? text.slice(1) : text)) readLine(reader, raw, offset + 1);
  return { blocks: reader.blocks, header: reader.header };
}
