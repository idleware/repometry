// Lines of the YAML subset pnpm writes: documents split at their markers, and the lines a flow node spans.

export interface Line {
  indent: number;
  text: string;
  readonly number: number;
  readonly position: number;
}

interface FlowScan {
  quote?: string;
  depth: number;
  previous?: string;
}

/** Split the text into the lines of each document; tab indentation and directives are refused. */
export function splitDocuments(text: string): Line[][] {
  const documents: Line[][] = [[]];
  let number = 0;
  for (const raw of text.replace(/^﻿/, '').split('\n')) {
    number++;
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    const lines = documents.at(-1)!;
    if (isMarker(line)) documents.push([]);
    else lines.push(readLine(line, number, lines.length));
  }
  return documents;
}

function isMarker(line: string): boolean {
  if (!/^(?:---|\.\.\.)(?:\s|$)/.test(line)) return false;
  const rest = line.slice(3).trim();
  if (rest !== '' && !rest.startsWith('#')) throw new Error('Unsupported YAML document content');
  return true;
}

function readLine(line: string, number: number, position: number): Line {
  const indent = /^ */.exec(line)![0].length;
  const rest = line.slice(indent);
  if (rest.startsWith('\t')) throw new Error('YAML indentation must not use tabs');
  if (indent === 0 && rest.startsWith('%')) throw new Error('Unsupported YAML directive');
  return { indent, text: rest.trim() === '' ? '' : rest, number, position };
}

export function isContent(line: Line): boolean {
  return line.text !== '' && !line.text.startsWith('#');
}

/** Collect the text of a flow collection or quoted scalar from its first line until it closes. */
export function gather(lines: readonly Line[], line: Line, start: string): { text: string; end: number; last: Line } {
  const scan: FlowScan = { depth: 0 };
  let text = start;
  let last = line;
  for (let position = 0; ; position++) {
    while (position >= text.length) {
      const following = lines[last.position + 1];
      if (following === undefined) throw new Error('Unterminated YAML flow node');
      last = following;
      text += '\n' + ' '.repeat(following.indent) + following.text;
    }
    position = scanChar(scan, text, position);
    if (scan.quote === undefined && scan.depth <= 0) return { text, end: position + 1, last };
  }
}

/** Step over one character and return the position of the last one it takes. */
function scanChar(scan: FlowScan, text: string, position: number): number {
  const char = text[position]!;
  const taken = scan.quote === undefined ? outside(scan, text, position) : inside(scan, text, position);
  if (!/\s/.test(char)) scan.previous = char;
  return taken;
}

/** Outside quotes: open a quote, enter or leave a collection, or refuse a comment. */
function outside(scan: FlowScan, text: string, position: number): number {
  const char = text[position]!;
  switch (char) {
    case '{': case '[': scan.depth++; break;
    case '}': case ']': scan.depth--; break;
    case '\'': case '"':
      if (scan.previous === undefined || /[[{,:?]/.test(scan.previous)) scan.quote = char;
      break;
    case '#':
      if (/\s/.test(text[position - 1] ?? '')) throw new Error('Unsupported comment in a YAML flow node');
  }
  return position;
}

/** Inside quotes: take an escaped character or a doubled single quote whole, or close the quote. */
function inside(scan: FlowScan, text: string, position: number): number {
  const char = text[position];
  if (scan.quote === '"' && char === '\\') return position + 1;
  if (char !== scan.quote) return position;
  if (char === '\'' && text[position + 1] === '\'') return position + 1;
  scan.quote = undefined;
  return position;
}
