/** The basic and literal TOML strings, single-line and multiline. */
import type { TomlToken } from './toml-statements.js';

export function readString(text: string, start: number, quote: string): [TomlToken, number] {
  const triple = quote.repeat(3);
  const multiline = text.startsWith(triple, start);
  const period = multiline ? triple : quote;
  const content = start + period.length;
  const close = closingQuote(text, content, quote, period);
  const end = multiline ? endOfQuotes(text, close + 3, quote) : close + 1;
  const value = text.slice(content, end - period.length);
  const trimmed = multiline ? value.replace(/^\r?\n/, '') : value;
  return [{ kind: 'text', value: quote === '"' ? basicString(trimmed, multiline) : trimmed }, end];
}

function closingQuote(text: string, position: number, quote: string, period: string): number {
  const multiline = period !== quote;
  for (let at = position; at < text.length; at += quote === '"' && text[at] === '\\' ? 2 : 1) {
    if (text.startsWith(period, at)) return at;
    if (!multiline && (text[at] === '\n' || text[at] === '\r')) break;
  }
  throw new Error('Unterminated TOML string');
}

function endOfQuotes(text: string, start: number, quote: string): number {
  let end = start;
  while (text[end] === quote && end < start + 2) end++;
  return end;
}

const escapes = new Map([['b', '\b'], ['t', '\t'], ['n', '\n'], ['f', '\f'], ['r', '\r'], ['"', '"'], ['\\', '\\']]);

function basicString(raw: string, multiline: boolean): string {
  return raw.replace(/\\(?:([ \t]*\r?\n[ \t\r\n]*)|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|([\s\S]))/g,
    (_match, joined: string | undefined, short: string | undefined, long: string | undefined, escaped: string | undefined) => {
      if (joined !== undefined && multiline) return '';
      const code = short ?? long;
      if (code !== undefined) return codePoint(code);
      const value = escapes.get(escaped!);
      if (value === undefined) throw new Error('Invalid TOML escape');
      return value;
    });
}

function codePoint(hex: string): string {
  const code = Number.parseInt(hex, 16);
  if (code >= 0xd800 && code <= 0xdfff) throw new Error('Invalid TOML Unicode escape');
  return String.fromCodePoint(code);
}
