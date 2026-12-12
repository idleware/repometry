import { Flow } from './pnpm-yaml-flow.js';
import type { Line } from './pnpm-yaml-lines.js';

/** A literal or folded block scalar after its header line, with the last line it takes. */
export function blockScalar(lines: readonly Line[], line: Line, header: string, indent: number): [string, Line] {
  const match = /^([|>])([+-]?)([1-9]?)([+-]?)\s*(?:#.*)?$/.exec(header);
  if (match === null) throw new Error('Invalid YAML block scalar header');
  const parts: string[] = [];
  let width = match[3] ? indent + Number(match[3]) : undefined;
  let kept = 0;
  let last = line;
  for (let at = line.position + 1; at < lines.length; at++) {
    const next = lines[at]!;
    if (next.text === '') {
      parts.push('');
      continue;
    }
    width ??= next.indent;
    if (next.indent < width || next.indent <= indent) break;
    parts.push(' '.repeat(next.indent - width) + next.text);
    kept = parts.length;
    last = next;
  }
  const content = parts.slice(0, kept);
  const body = match[1] === '>' ? fold(content) : content.join('\n');
  return [(match[2] || match[4]) === '-' || body === '' ? body : body + '\n', last];
}

function fold(lines: readonly string[]): string {
  return lines.reduce((all, part, at) => at === 0 ? part
    : all + (part === '' || lines[at - 1] === '' || part.startsWith(' ') ? '\n' : ' ') + part, '');
}

/** Split `key: rest` into the key and the text after its colon. */
export function splitKey(text: string): { key: string; rest: string } | undefined {
  if (text.startsWith('\'') || text.startsWith('"')) return quotedKey(text);
  if (/^[[\]{}#&*!|>%@`,]/.test(text)) return undefined;
  const colon = keyColon(text);
  const key = text.slice(0, colon).trimEnd();
  return key === '' ? undefined : { key, rest: text.slice(colon + 1) };
}

function quotedKey(text: string): { key: string; rest: string } | undefined {
  const flow = new Flow(text);
  let key: string;
  try {
    key = flow.quoted();
  } catch {
    return undefined;
  }
  const after = text.slice(flow.position).trimStart();
  return after[0] === ':' && (after.length === 1 || /\s/.test(after[1]!)) ? { key, rest: after.slice(1) } : undefined;
}

/** The position of the colon that ends a plain key; 0 when a comment or the end of the text comes first. */
function keyColon(text: string): number {
  for (let position = 0; position < text.length; position++) {
    if (text[position] === '#' && /\s/.test(text[position - 1] ?? '')) return 0;
    if (text[position] === ':' && (position + 1 === text.length || /\s/.test(text[position + 1]!))) return position;
  }
  return 0;
}

export function stripComment(text: string): string {
  const match = /\s#/.exec(text);
  return match === null ? text : text.slice(0, match.index);
}
