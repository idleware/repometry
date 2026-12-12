import type { Span } from '@repometry/core/internal/language.js';
import { after, ComponentSyntaxError, expressionEnd } from './component-expressions.js';
import { readTag } from './component-tags.js';

export { ComponentSyntaxError } from './component-expressions.js';

export type ComponentKind = 'vue' | 'svelte';

/** The body of a top-level script element, with its attributes. */
export interface ScriptBlock extends Span {
  readonly attributes: ReadonlyMap<string, string>;
}

// Void elements of the HTML Living Standard and the obsolete ones Vue and Svelte still accept. Names compare with case, as
// in both compilers, so a component such as <Link> or <Input> keeps its end tag.
const voidElements = new Set(['area', 'base', 'br', 'col', 'command', 'embed', 'hr', 'img', 'input', 'keygen', 'link', 'meta',
  'param', 'source', 'track', 'wbr']);
const rawTextElements = new Set(['script', 'style']);
const tagStart = /[A-Za-z]/;
type OpenElement = { readonly name: string; readonly start: number };

/**
 * Finds the script elements at the top level of a Vue single-file component or a Svelte component: outside `<template>`,
 * other elements and HTML comments. A script body ends at the first `</script` after it. Vue reads every other top-level
 * block, and a `<template>` in another language, as raw text. Markup skips quoted attribute values, Vue `{{ }}`
 * interpolations and Svelte `{ }` expressions, which are read up to their balancing brace past comments and string and
 * template literals. Regular-expression literals are not recognized there.
 */
export function componentScripts(text: string, kind: ComponentKind): ScriptBlock[] {
  const blocks: ScriptBlock[] = [];
  const open: OpenElement[] = [];
  let index = 0;
  while (index < text.length) {
    const character = text[index];
    if (character !== '<') {
      index = character === '{' ? interpolationEnd(text, index, kind, open.length > 0) : index + 1;
      continue;
    }
    const declaration = declarationEnd(text, index);
    if (declaration !== undefined) {
      index = declaration;
      continue;
    }
    const closing = text[index + 1] === '/';
    const nameStart = index + (closing ? 2 : 1);
    // A less-than sign that does not start a tag name is text.
    if (!tagStart.test(text[nameStart] ?? '')) {
      index++;
      continue;
    }
    const tag = readTag(text, kind, index, nameStart);
    index = closing ? closeElement(open, tag) : openElement(text, kind, tag, open, blocks);
  }
  const unclosed = open.at(-1);
  if (unclosed) throw new ComponentSyntaxError(`<${unclosed.name}> is not closed`, unclosed.start);
  return blocks;
}

function interpolationEnd(text: string, index: number, kind: ComponentKind, withinMarkup: boolean): number {
  if (kind === 'svelte') return expressionEnd(text, index);
  if (!withinMarkup || text[index + 1] !== '{') return index + 1;
  // Vue reads an interpolation without its closing delimiter as text.
  const end = text.indexOf('}}', index + 2);
  return end < 0 ? index + 2 : end + 2;
}

function declarationEnd(text: string, index: number): number | undefined {
  if (text.startsWith('<!--', index)) return after(text, '-->', index + 4, index, 'HTML comment');
  if (text[index + 1] === '!' || text[index + 1] === '?') return after(text, '>', index + 2, index, 'markup declaration');
  return undefined;
}

function closeElement(open: OpenElement[], tag: ReturnType<typeof readTag>): number {
  const depth = open.findLastIndex(({ name }) => name === tag.name);
  if (depth < 0) throw new ComponentSyntaxError(`</${tag.name}> closes no open element`, tag.start);
  open.length = depth;
  return tag.end;
}

function openElement(text: string, kind: ComponentKind, tag: ReturnType<typeof readTag>, open: OpenElement[], blocks: ScriptBlock[]): number {
  if (tag.selfClosing || voidElements.has(tag.name)) return tag.end;
  const topLevel = open.length === 0;
  const markup = !topLevel || kind === 'svelte' || tag.name === 'template' && (tag.attributes.get('lang') ?? 'html') === 'html';
  if (markup && !rawTextElements.has(tag.name)) {
    open.push({ name: tag.name, start: tag.start });
    return tag.end;
  }
  const end = text.indexOf('</' + tag.name, tag.end);
  if (end < 0) throw new ComponentSyntaxError(`<${tag.name}> is not closed`, tag.start);
  if (topLevel && tag.name === 'script') blocks.push({ start: tag.end, end, attributes: tag.attributes });
  return after(text, '>', end, end, `</${tag.name}> end tag`);
}

/** Replaces every character outside the spans with a space and keeps line breaks, so offsets stay those of the file. */
export function maskOutside(text: string, spans: readonly Span[]): string {
  let masked = '';
  let offset = 0;
  for (const { start, end } of spans) {
    masked += blank(text.slice(offset, start)) + text.slice(start, end);
    offset = end;
  }
  return masked + blank(text.slice(offset));
}

function blank(text: string): string {
  return text.replace(/[^\n\r\u2028\u2029]/g, ' ');
}
