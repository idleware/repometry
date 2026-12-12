/** A component the tag scanner cannot read. `pos` is the offset of the construct left open or unmatched. */
export class ComponentSyntaxError extends SyntaxError {
  constructor(message: string, readonly pos: number) {
    super(message);
  }
}

/** The offset after the brace that balances the one at `start`, past comments and string and template literals. */
export function expressionEnd(text: string, start: number): number {
  let depth = 0;
  for (let index = start; index < text.length; index++) {
    const char = text[index];
    if (char === '{') depth++;
    else if (char === '}' && --depth === 0) return index + 1;
    else if (char === '"' || char === "'") index = stringEnd(text, index, char);
    else if (char === '`') index = templateEnd(text, index);
    else if (char === '/') index = commentEnd(text, index);
  }
  throw new ComponentSyntaxError('An expression is not closed', start);
}

function commentEnd(text: string, start: number): number {
  const next = text[start + 1];
  if (next === '/') return lineEnd(text, start);
  if (next === '*') return after(text, '*/', start + 2, start, 'A comment') - 1;
  return start;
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

export function after(text: string, marker: string, from: number, start: number, what: string): number {
  const end = text.indexOf(marker, from);
  if (end < 0) throw new ComponentSyntaxError(`${what} is not closed`, start);
  return end + marker.length;
}
