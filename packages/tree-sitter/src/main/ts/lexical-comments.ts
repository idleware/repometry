import type { LanguageSyntax } from '@repometry/core';
import type { Span } from '@repometry/core/internal/language.js';

type Literal = NonNullable<LanguageSyntax['strings']>[number] & { readonly kind: 'string' };
type Comment = { readonly kind: 'comment'; readonly quote: string; readonly end?: string };
type Form = Literal | Comment;
type Frame = { readonly form: Literal; readonly dollars: number } | { depth: number };

export function lexicalComments(text: string, syntax: LanguageSyntax, shebang: boolean): Span[] {
  const byStart = indexForms(syntax);
  const frames: Frame[] = [];
  const comments: Span[] = [];
  const first = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  let index = first;
  if (shebang && text.startsWith('#!', first)) {
    index = lineEnd(text, first + 2);
    comments.push({ start: first, end: index });
  }

  while (index < text.length) {
    const frame = frames.at(-1);
    if (frame !== undefined && 'form' in frame) {
      index = readLiteral(text, index, frame, frames);
      continue;
    }
    const char = text[index]!;
    const start = index;
    const form = byStart.get(char)?.find(value => text.startsWith(value.quote, start));
    switch (form?.kind) {
      case 'comment':
        index = readComment(form, text, index, comments, syntax.nestedBlockComments);
        continue;
      case 'string':
        frames.push({ form, dollars: 1 });
        index += form.quote.length;
        continue;
    }
    if (char === '$') {
      index = readDollarPrefix(text, index, byStart, frames);
      continue;
    }
    if (frame !== undefined) readBrace(frame, char, frames);
    index++;
  }
  return comments;
}

function indexForms(syntax: LanguageSyntax): ReadonlyMap<string, Form[]> {
  const forms: Form[] = [
    ...(syntax.lineComments ?? []).map(quote => ({ kind: 'comment' as const, quote })),
    ...(syntax.blockComments ?? []).map(([quote, end]) => ({ kind: 'comment' as const, quote, end })),
    ...(syntax.strings ?? []).map(form => ({ kind: 'string' as const, ...form })),
  ];
  forms.sort((left, right) => right.quote.length - left.quote.length);
  const byStart = new Map<string, Form[]>();
  for (const form of forms) {
    const start = form.quote[0]!;
    const matches = byStart.get(start) ?? [];
    matches.push(form);
    byStart.set(start, matches);
  }
  return byStart;
}

function readComment(form: Comment, text: string, start: number, comments: Span[], nested?: boolean): number {
  const body = start + form.quote.length;
  const end = form.end === undefined ? lineEnd(text, body) : blockEnd(text, body, form.quote, form.end, nested);
  comments.push({ start, end });
  return end;
}

function readDollarPrefix(text: string, start: number, byStart: ReadonlyMap<string, Form[]>, frames: Frame[]): number {
  const index = runEnd(text, start, '$');
  const dollars = index - start;
  if (dollars <= 1) return index;
  const forms = byStart.get(text[index]!);
  if (forms === undefined) return index;
  for (const form of forms) {
    if (form.kind !== 'string' || !form.dollarInterpolation || !text.startsWith(form.quote, index)) continue;
    frames.push({ form, dollars });
    return index + form.quote.length;
  }
  return index;
}

function readBrace(frame: { depth: number }, char: string, frames: Frame[]): void {
  if (char === '{') frame.depth++;
  if (char === '}' && --frame.depth === 0) frames.pop();
}

function readLiteral(text: string, index: number, { form, dollars }: Extract<Frame, { form: Literal }>, frames: Frame[]): number {
  const char = text[index]!;
  if (!form.multiline && isLineEnd(char)) {
    frames.pop();
    return index;
  }
  if (!form.raw && char === '\\' && (form.multiline || !isLineEnd(text[index + 1]))) return index + 2;
  const end = form.end ?? form.quote;
  if (text.startsWith(end, index)) return closeLiteral(form, text, index, end, frames);
  return form.dollarInterpolation && char === '$' ? interpolate(text, index, dollars, frames) : index + 1;
}

function closeLiteral(form: Literal, text: string, index: number, end: string, frames: Frame[]): number {
  const next = index + end.length;
  if (form.doubleEnd && text.startsWith(end, next)) return next + end.length;
  frames.pop();
  return form.dollarInterpolation && form.raw && end === '"""' ? runEnd(text, index, '"') : next;
}

function interpolate(text: string, index: number, dollars: number, frames: Frame[]): number {
  const after = runEnd(text, index, '$');
  if (after - index < dollars || text[after] !== '{') return after;
  frames.push({ depth: 1 });
  return after + 1;
}

function runEnd(text: string, index: number, char: string): number {
  while (text[index] === char) index++;
  return index;
}

function isLineEnd(char: string | undefined): boolean {
  return char === '\r' || char === '\n';
}

function lineEnd(text: string, index: number): number {
  while (index < text.length && !isLineEnd(text[index])) index++;
  return index;
}

function blockEnd(text: string, index: number, start: string, end: string, nested = false): number {
  let depth = 1;
  while (index < text.length) {
    if (text.startsWith(end, index)) {
      index += end.length;
      if (--depth === 0) break;
    } else if (nested && text.startsWith(start, index)) {
      depth++;
      index += start.length;
    } else index++;
  }
  return index;
}

export function mergeComments(parsed: readonly Span[], scanned: readonly Span[]): Span[] {
  const merged: Span[] = [];
  for (const next of [...parsed, ...scanned].sort((a, b) => a.start - b.start)) {
    const previous = merged.at(-1);
    if (!previous || previous.end < next.start) merged.push(next);
    else if (next.end > previous.end) merged[merged.length - 1] = { start: previous.start, end: next.end };
  }
  return merged;
}
