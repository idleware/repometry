import { readLines } from './lines.js';

interface Coordinate {
  readonly name: string;
  readonly version: string;
}

interface Requirement extends Coordinate {
  readonly line: number;
  readonly indirect: boolean;
}

interface Replacement {
  readonly previous: { readonly name: string; readonly version?: string };
  readonly next: Coordinate | { readonly path: string };
}

interface Manifest {
  module?: string;
  readonly requirements: Requirement[];
  readonly replacements: Replacement[];
  readonly excluded: Coordinate[];
  tools: boolean;
}

const directives = new Set(['module', 'go', 'toolchain', 'godebug', 'require', 'exclude', 'replace', 'retract', 'tool', 'ignore']);
const blocks = new Set(['require', 'exclude', 'replace', 'retract', 'tool', 'ignore', 'godebug']);
const modulePath = /^[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*$/;

export function readGoMod(text: string): Manifest & { readonly module: string } {
  const result: Manifest = { requirements: [], replacements: [], excluded: [], tools: false };
  let block: string | undefined;
  for (const { text: row, offset } of readLines(text)) {
    const { items, comment } = readLine(row);
    if (items.length === 0) continue;
    if (block && items.length === 1 && items[0] === ')') {
      block = undefined;
      continue;
    }
    const name = block ?? items.shift()!;
    if (!directives.has(name)) throw invalid(offset);
    if (!block && blocks.has(name) && items.length === 1 && items[0] === '(') {
      block = name;
    } else {
      record(result, name, items, comment, offset);
    }
  }
  if (block !== undefined || result.module === undefined) throw new Error('Incomplete go.mod');
  return { ...result, module: result.module };
}

function invalid(offset: number): Error {
  return new Error('Invalid go.mod directive at line ' + (offset + 1));
}

function record(manifest: Manifest, directive: string, items: readonly string[], comment: string, offset: number): void {
  switch (directive) {
    case 'module':
      if (manifest.module !== undefined || items.length !== 1 || !modulePath.test(items[0]!)) throw invalid(offset);
      manifest.module = items[0];
      break;
    case 'require':
      manifest.requirements.push({ ...moduleVersion(items, offset), indirect: isIndirect(comment),
        line: offset + 1 });
      break;
    case 'exclude':
      manifest.excluded.push(moduleVersion(items, offset));
      break;
    case 'replace':
      manifest.replacements.push(replacement(items, offset));
      break;
    case 'tool':
      if (items.length !== 1 || !modulePath.test(items[0]!)) throw invalid(offset);
      manifest.tools = true;
      break;
    default:
      if (items.length === 0 || items.includes('(') || items.includes(')')) throw invalid(offset);
  }
}

function isIndirect(comment: string): boolean {
  const text = comment.trimEnd();
  return text === 'indirect' || /^indirect;\s+\S/.test(text);
}

function moduleVersion(items: readonly string[], offset: number): Coordinate {
  const [name, version] = items;
  if (items.length !== 2 || !modulePath.test(name!) || !version || /[\s()]/.test(version)) throw invalid(offset);
  return { name: name!, version };
}

function replacement(items: readonly string[], offset: number): Replacement {
  const arrow = items.indexOf('=>');
  if ((arrow !== 1 && arrow !== 2) || !modulePath.test(items[0]!)) throw invalid(offset);
  const previous = arrow === 2 ? moduleVersion(items.slice(0, arrow), offset) : { name: items[0]! };
  const next = items.slice(arrow + 1);
  if (next.length === 1 && /^(?:[.]{1,2}(?:[\\/]|$)|[\\/]|[A-Za-z]:[\\/])/.test(next[0]!)) {
    return { previous, next: { path: next[0]! } };
  }
  return { previous, next: moduleVersion(next, offset) };
}

const interpreted = /"(?:[^"\\\r\n]|\\[^\r\n])*"/y;
const literal = /(?:[^\t \r()/'\x60"]|\/(?![/*]))+/y;

function readLine(line: string): { items: string[]; comment: string } {
  const items: string[] = [];
  for (let position = 0; position < line.length;) {
    const char = line[position]!;
    if (char === ' ' || char === '\t' || char === '\r') {
      position++;
    } else if (line.startsWith('//', position)) {
      return { items, comment: line.slice(position + 2).trimStart() };
    } else if (line.startsWith('/*', position)) {
      throw new Error('Go manifests use line comments');
    } else if (char === '(' || char === ')') {
      items.push(char);
      position++;
    } else {
      const [word, end] = token(line, position, char);
      items.push(word);
      position = end;
    }
  }
  return { items, comment: '' };
}

function token(line: string, position: number, char: string): [string, number] {
  const grave = '\x60';
  if (char === grave) {
    const end = line.indexOf(grave, position + 1);
    if (end < 0) throw new Error('Unclosed go.mod string');
    return [line.slice(position + 1, end), end + 1];
  }
  const pattern = char === '"' ? interpreted : literal;
  pattern.lastIndex = position;
  const found = pattern.exec(line);
  if (found === null) throw new Error('Invalid go.mod token');
  const raw = found[0];
  return [char === '"' ? unquote(raw.slice(1, -1)) : raw, pattern.lastIndex];
}

const escapes = new Map([
  ['a', '\x07'], ['b', '\b'], ['f', '\f'], ['n', '\n'], ['r', '\r'], ['t', '\t'], ['v', '\x0b'], ['\\', '\\'], ['"', '"'],
]);

function unquote(raw: string): string {
  return raw.replace(/\\(?:([0-7]{3})|x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|(.))/g,
    (_match, octal: string | undefined, byte: string | undefined, short: string | undefined, long: string | undefined,
      char: string | undefined) => {
      if (octal !== undefined) {
        const point = Number.parseInt(octal, 8);
        if (point < 256) return String.fromCharCode(point);
        throw new Error('Invalid go.mod byte escape');
      }
      const hex = byte ?? short ?? long;
      if (hex !== undefined) {
        const point = Number.parseInt(hex, 16);
        if (point >= 0xd800 && point <= 0xdfff) throw new Error('Invalid go.mod Unicode escape');
        return String.fromCodePoint(point);
      }
      const escaped = escapes.get(char!);
      if (escaped === undefined) throw new Error('Invalid go.mod escape');
      return escaped;
    });
}
