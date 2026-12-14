import type { Instruction } from './dockerfile-parser.js';

/** Split on unquoted whitespace and keep quotes and escapes as written. */
export function rawWords(text: string): string[] {
  const result: string[] = [];
  let word = '';
  let quote = '';
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quote === '' && /\s/.test(char)) {
      if (word !== '') result.push(word);
      word = '';
      continue;
    }
    word += char;
    if (quote === '' && (char === '"' || char === "'")) quote = char;
    else if (char === quote) quote = '';
    else if (char === '\\' && quote !== "'" && index + 1 < text.length) word += text[++index];
  }
  if (word !== '') result.push(word);
  return result;
}

/** Split Dockerfile arguments into words with quotes removed and the escape character applied. */
export function words(text: string, escape: string): string[] {
  const result: string[] = [];
  let word = '';
  let quote = '';
  let started = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quote !== '') {
      index = quotedWord(index, char);
      continue;
    }
    if (/\s/.test(char)) {
      if (started) result.push(word);
      word = '';
      started = false;
      continue;
    }
    started = true;
    if (char === '"' || char === "'") quote = char;
    else if (char === escape && index + 1 < text.length) word += text[++index];
    else word += char;
  }
  if (started) result.push(word);
  return result;

  function quotedWord(index: number, char: string): number {
    if (char === quote) quote = '';
    else if (quote === '"' && char === escape && ['"', '$', escape].includes(text[index + 1] ?? '')) word += text[++index];
    else word += char;
    return index;
  }
}

export function jsonArray(text: string): string[] | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) && value.every((item): item is string => typeof item === 'string') ? value : undefined;
  } catch {
    return undefined;
  }
}

export function variables(instruction: Instruction, escape: string): { readonly name: string; readonly value: string | undefined }[] {
  const items = words(instruction.args, escape);
  if (instruction.keyword === 'ENV' && items[0] !== undefined && !items[0].includes('=')) {
    const rest = instruction.args.replace(/^\S+\s*/, '');
    return [{ name: items[0], value: rest === '' ? undefined : words(rest, escape).join(' ') }];
  }
  return items.map(item => {
    const at = item.indexOf('=');
    return at < 0 ? { name: item, value: undefined } : { name: item.slice(0, at), value: item.slice(at + 1) };
  });
}

export function isRemoteAdd(args: string, escape: string): boolean {
  const flags = rawWords(args);
  const firstSource = flags.findIndex(word => !word.startsWith('--'));
  if (flags.slice(0, firstSource < 0 ? flags.length : firstSource).some(flag => flag.startsWith('--checksum'))) return false;
  const rest = args.replace(/^(?:--\S+\s+)*/, '');
  const items = (rest.startsWith('[') ? jsonArray(rest) : undefined) ?? words(rest, escape);
  return items.slice(0, -1).some(source => /^https?:\/\//i.test(source));
}
