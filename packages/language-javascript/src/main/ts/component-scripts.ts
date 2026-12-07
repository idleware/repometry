import type { Span } from '@repometry/core/internal/model/source-lines.js';

export type ComponentKind = 'vue' | 'svelte';

/** The body of a top-level script element, with its attributes. */
export interface ScriptBlock extends Span {
  readonly attributes: ReadonlyMap<string, string>;
}

/** A component the tag scanner cannot read. `pos` is the offset of the construct left open or unmatched. */
export class ComponentSyntaxError extends SyntaxError {
  constructor(message: string, readonly pos: number) {
    super(message);
  }
}

// Void elements of the HTML Living Standard and the obsolete ones Vue and Svelte still accept. Names compare with case, as
// in both compilers, so a component such as <Link> or <Input> keeps its end tag.
const voidElements = new Set(['area', 'base', 'br', 'col', 'command', 'embed', 'hr', 'img', 'input', 'keygen', 'link', 'meta',
  'param', 'source', 'track', 'wbr']);
const rawTextElements = new Set(['script', 'style']);
const space = /[\t\n\f\r ]/;

/**
 * Finds the script elements at the top level of a Vue single-file component or a Svelte component: outside `<template>`,
 * other elements and HTML comments. A script body ends at the first `</script` after it. Vue reads every other top-level
 * block, and a `<template>` in another language, as raw text. Markup skips quoted attribute values, Vue `{{ }}`
 * interpolations and Svelte `{ }` expressions, which are read up to their balancing brace past comments and string and
 * template literals. Regular-expression literals are not recognized there.
 */
export function componentScripts(text: string, kind: ComponentKind): ScriptBlock[] {
  const blocks: ScriptBlock[] = [];
  const open: { readonly name: string; readonly start: number }[] = [];
  let index = 0;
  while (index < text.length) {
    if (kind === 'svelte' && text[index] === '{') {
      index = expressionEnd(text, index);
      continue;
    }
    if (kind === 'vue' && open.length && text.startsWith('{{', index)) {
      // Vue reads an interpolation without its closing delimiter as text.
      const end = text.indexOf('}}', index + 2);
      index = end < 0 ? index + 2 : end + 2;
      continue;
    }
    if (text[index] !== '<') {
      index++;
      continue;
    }
    if (text.startsWith('<!--', index)) {
      index = after(text, '-->', index + 4, index, 'HTML comment');
      continue;
    }
    if (text[index + 1] === '!' || text[index + 1] === '?') {
      index = after(text, '>', index + 2, index, 'markup declaration');
      continue;
    }
    const closing = text[index + 1] === '/';
    const nameStart = index + (closing ? 2 : 1);
    // A less-than sign that does not start a tag name is text.
    if (!/[A-Za-z]/.test(text[nameStart] ?? '')) {
      index++;
      continue;
    }
    const tag = readTag(text, kind, index, nameStart);
    if (closing) {
      const depth = open.findLastIndex(({ name }) => name === tag.name);
      if (depth < 0) throw new ComponentSyntaxError(`</${tag.name}> closes no open element`, index);
      open.length = depth;
      index = tag.end;
      continue;
    }
    index = tag.end;
    if (tag.selfClosing || voidElements.has(tag.name)) continue;
    const topLevel = open.length === 0;
    const markup = !topLevel || kind === 'svelte'
      || tag.name === 'template' && (tag.attributes.get('lang') ?? 'html') === 'html';
    if (!markup || rawTextElements.has(tag.name)) {
      const end = text.indexOf('</' + tag.name, index);
      if (end < 0) throw new ComponentSyntaxError(`<${tag.name}> is not closed`, tag.start);
      if (topLevel && tag.name === 'script') blocks.push({ start: index, end, attributes: tag.attributes });
      index = after(text, '>', end, end, `</${tag.name}> end tag`);
      continue;
    }
    open.push({ name: tag.name, start: tag.start });
  }
  const unclosed = open.at(-1);
  if (unclosed) throw new ComponentSyntaxError(`<${unclosed.name}> is not closed`, unclosed.start);
  return blocks;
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

function readTag(text: string, kind: ComponentKind, start: number, nameStart: number) {
  let index = nameStart;
  while (index < text.length && !space.test(text[index]!) && text[index] !== '>' && !text.startsWith('/>', index)) index++;
  const name = text.slice(nameStart, index);
  const attributes = new Map<string, string>();
  for (;;) {
    while (index < text.length && (space.test(text[index]!) || text[index] === '/' && text[index + 1] !== '>')) index++;
    if (index >= text.length) throw new ComponentSyntaxError(`<${name}> tag is not closed`, start);
    if (text[index] === '>') return { name, attributes, start, end: index + 1, selfClosing: false };
    if (text.startsWith('/>', index)) return { name, attributes, start, end: index + 2, selfClosing: true };
    if (kind === 'svelte' && text[index] === '{') {
      index = expressionEnd(text, index);
      continue;
    }
    const attributeStart = index;
    while (index < text.length && !space.test(text[index]!) && !'=>'.includes(text[index]!) && !text.startsWith('/>', index)) index++;
    const attribute = text.slice(attributeStart, index).toLowerCase();
    let value = '';
    let next = index;
    while (next < text.length && space.test(text[next]!)) next++;
    if (text[next] === '=') {
      index = next + 1;
      while (index < text.length && space.test(text[index]!)) index++;
      const quote = text[index];
      if (quote === '"' || quote === "'") {
        const valueStart = index + 1;
        index = valueStart;
        while (index < text.length && text[index] !== quote) {
          index = kind === 'svelte' && text[index] === '{' ? expressionEnd(text, index) : index + 1;
        }
        if (index >= text.length) throw new ComponentSyntaxError(`A value of <${name}> is not closed`, valueStart - 1);
        value = text.slice(valueStart, index);
        index++;
      } else {
        const valueStart = index;
        while (index < text.length && !space.test(text[index]!) && text[index] !== '>') {
          index = kind === 'svelte' && text[index] === '{' ? expressionEnd(text, index) : index + 1;
        }
        value = text.slice(valueStart, index);
      }
    }
    attributes.set(attribute, value);
  }
}

/** The offset after the brace that balances the one at `start`, past comments and string and template literals. */
function expressionEnd(text: string, start: number): number {
  let depth = 0;
  for (let index = start; index < text.length; index++) {
    const char = text[index];
    if (char === '{') depth++;
    else if (char === '}' && --depth === 0) return index + 1;
    else if (char === '"' || char === "'") index = stringEnd(text, index, char);
    else if (char === '`') index = templateEnd(text, index);
    else if (text.startsWith('//', index)) index = lineEnd(text, index);
    else if (text.startsWith('/*', index)) index = after(text, '*/', index + 2, index, 'A comment') - 1;
  }
  throw new ComponentSyntaxError('An expression is not closed', start);
}

function lineEnd(text: string, start: number): number {
  const end = text.slice(start).search(/[\n\r\u2028\u2029]/);
  return end < 0 ? text.length : start + end;
}

function stringEnd(text: string, start: number, quote: string): number {
  for (let index = start + 1; index < text.length; index++) {
    if (text[index] === '\\') index++;
    else if (text[index] === quote) return index;
  }
  throw new ComponentSyntaxError('A string is not closed', start);
}

function templateEnd(text: string, start: number): number {
  for (let index = start + 1; index < text.length; index++) {
    if (text[index] === '\\') index++;
    else if (text[index] === '`') return index;
    else if (text.startsWith('${', index)) index = expressionEnd(text, index + 1) - 1;
  }
  throw new ComponentSyntaxError('A template literal is not closed', start);
}

function after(text: string, marker: string, from: number, start: number, what: string): number {
  const end = text.indexOf(marker, from);
  if (end < 0) throw new ComponentSyntaxError(`${what} is not closed`, start);
  return end + marker.length;
}
