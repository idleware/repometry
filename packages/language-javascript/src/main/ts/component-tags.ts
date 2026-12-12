import type { ComponentKind } from './component-scripts.js';

import { ComponentSyntaxError, expressionEnd } from './component-expressions.js';

/** ASCII whitespace accepted by the HTML tag scanner. */
function isSpace(text: string, index: number): boolean {
  const code = text.charCodeAt(index);
  return code === 0x20 || (code >= 0x09 && code <= 0x0d && code !== 0x0b);
}

export function readTag(text: string, kind: ComponentKind, start: number, nameStart: number) {
  let index = nameStart;
  while (index < text.length && !isSpace(text, index) && text[index] !== '>' && !text.startsWith('/>', index)) index++;
  const name = text.slice(nameStart, index);
  const attributes = new Map<string, string>();
  for (;;) {
    index = betweenAttributes(text, index);
    if (index >= text.length) throw new ComponentSyntaxError(`<${name}> tag is not closed`, start);
    if (text[index] === '>') return { name, attributes, start, end: index + 1, selfClosing: false };
    if (text.startsWith('/>', index)) return { name, attributes, start, end: index + 2, selfClosing: true };
    if (kind === 'svelte' && text[index] === '{') {
      index = expressionEnd(text, index);
      continue;
    }
    const attributeStart = index;
    index = attributeNameEnd(text, index);
    const attribute = text.slice(attributeStart, index).toLowerCase();
    const equals = withoutSpace(text, index);
    if (text[equals] !== '=') {
      attributes.set(attribute, '');
      continue;
    }
    index = recordValue(attribute, equals + 1);
  }

  function recordValue(attribute: string, afterEquals: number): number {
    const start = withoutSpace(text, afterEquals);
    const quote = text[start];
    if (quote === '"' || quote === "'") {
      const end = quotedValueEnd(text, kind, start + 1, quote, name);
      attributes.set(attribute, text.slice(start + 1, end));
      return end + 1;
    }
    const end = unquotedValueEnd(text, kind, start);
    attributes.set(attribute, text.slice(start, end));
    return end;
  }
}

function betweenAttributes(text: string, index: number): number {
  while (index < text.length && (isSpace(text, index) || text[index] === '/' && text[index + 1] !== '>')) index++;
  return index;
}

function attributeNameEnd(text: string, index: number): number {
  while (index < text.length && !isSpace(text, index) && !'=>'.includes(text[index]!) && !text.startsWith('/>', index)) index++;
  return index;
}

function withoutSpace(text: string, index: number): number {
  while (index < text.length && isSpace(text, index)) index++;
  return index;
}

function quotedValueEnd(text: string, kind: ComponentKind, start: number, quote: string, tag: string): number {
  let index = start;
  while (index < text.length && text[index] !== quote) {
    index = kind === 'svelte' && text[index] === '{' ? expressionEnd(text, index) : index + 1;
  }
  if (index >= text.length) throw new ComponentSyntaxError(`A value of <${tag}> is not closed`, start - 1);
  return index;
}

function unquotedValueEnd(text: string, kind: ComponentKind, start: number): number {
  let index = start;
  while (index < text.length && !isSpace(text, index) && text[index] !== '>') {
    index = kind === 'svelte' && text[index] === '{' ? expressionEnd(text, index) : index + 1;
  }
  return index;
}
