import { readLines } from './lines.js';
import { readLine } from './go-mod-tokens.js';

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
  if (items.length !== 2 || !modulePath.test(name!) || !version || /[\s()\p{Cc}]/u.test(version)) throw invalid(offset);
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
