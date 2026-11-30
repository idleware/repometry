import { declaredLicense } from './license-evidence.js';

const literal = '"([^"\\\\]*)"|\'([^\'\\\\]*)\'';
const section = /^\s*\[([^\[\]]+)\]\s*(?:#.*)?$/;
const stringAssignment = (field: string) => new RegExp('^\\s*' + field + '\\s*=\\s*(?:' + literal + ')\\s*(?:#.*)?$');
const license = stringAssignment('license');
const licenseFile = stringAssignment('license-file');
const arrayTable = /^\s*\[\[[^\[\]]+\]\]\s*(?:#.*)?$/;
const arrayTokens = /"(?:\\.|[^"\\])*"|'[^']*'|#.*|[\[\]]/g;
const multiline = /^\s*[^=#]+?=\s*("""|''')/;

export function tomlLicense(text: string, sections: readonly string[]): string | undefined {
  return readTomlString(text, sections, license);
}

export function tomlLicenseFile(text: string, sections: readonly string[]): string | undefined {
  return readTomlString(text, sections, licenseFile);
}

function readTomlString(text: string, sections: readonly string[], assignment: RegExp): string | undefined {
  let selected = false;
  for (const line of topLevelLines(text)) {
    const title = tableName(line);
    if (title !== undefined) {
      selected = sections.includes(title);
      continue;
    }
    const value = selected ? assignment.exec(line) : null;
    if (value) return declaredLicense(value[1] ?? value[2]);
  }
  return undefined;
}

function tableName(line: string): string | undefined {
  return section.exec(line)?.[1]?.trim() ?? (arrayTable.test(line) ? '' : undefined);
}

function* topLevelLines(text: string): Iterable<string> {
  let depth = 0;
  const statement: string[] = [];
  const string = { quote: undefined as string | undefined };
  for (const line of text.split(/\r?\n/)) {
    if (inMultilineString(line, string)) continue;
    if (depth === 0 && tableName(line) !== undefined) {
      yield line;
      continue;
    }
    statement.push(line);
    depth = arrayDepth(line, depth);
    if (depth === 0) {
      yield statement.join('\n');
      statement.length = 0;
    }
  }
}

function inMultilineString(line: string, state: { quote: string | undefined }): boolean {
  if (state.quote !== undefined) {
    if (line.includes(state.quote)) state.quote = undefined;
    return true;
  }
  const opening = multiline.exec(line);
  if (opening === null) return false;
  if (!line.includes(opening[1]!, opening[0].length)) state.quote = opening[1];
  return true;
}

function arrayDepth(line: string, depth: number): number {
  for (const [token] of line.matchAll(arrayTokens)) {
    if (token === '[') depth++;
    else if (token === ']') depth = Math.max(0, depth - 1);
  }
  return depth;
}

export function tomlWorkspace(text: string, title: string): { members: readonly string[]; exclude: readonly string[] } {
  let selected = false;
  let members: readonly string[] = [];
  let exclude: readonly string[] = [];
  for (const statement of topLevelLines(text)) {
    const table = tableName(statement);
    if (table !== undefined) {
      selected = table === title;
      continue;
    }
    if (!selected) continue;
    const fields = /^\s*(members|exclude)\s*=\s*\[([\s\S]*)\]\s*(?:#.*)?$/.exec(statement);
    if (fields?.[1] === 'members') members = literalStrings(fields[2]!);
    if (fields?.[1] === 'exclude') exclude = literalStrings(fields[2]!);
  }
  return { members, exclude };
}

function literalStrings(text: string): readonly string[] {
  const tokens = /\s+|#.*|"([^"\\]*)"|'([^']*)'|,/y;
  const strings: string[] = [];
  let value = true;
  while (tokens.lastIndex < text.length) {
    const next = tokens.exec(text);
    if (next === null) return [];
    if (/^\s|^#/.test(next[0])) continue;
    const string = next[1] ?? next[2];
    if (value && string !== undefined) strings.push(string);
    else if (value || next[0] !== ',') return [];
    value = !value;
  }
  return strings;
}
