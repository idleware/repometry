/**
 * Turn JSONC (line and block comments, trailing commas) into JSON of the same length and line layout: comments and
 * trailing commas become spaces, so offsets and line numbers still point into the original text.
 */
export function jsoncToJson(text: string): string {
  const parts: string[] = [];
  let from = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  let index = from;
  const blank = (start: number, end: number): void => {
    parts.push(text.slice(from, start), text.slice(start, end).replace(/[^\n\r]/g, ' '));
    from = end;
  };
  while (index < text.length) {
    const char = text[index];
    if (char === '"') {
      index = stringEnd(text, index) + 1;
    } else if (char === '/' && text[index + 1] === '/') {
      const end = text.indexOf('\n', index);
      blank(index, end < 0 ? text.length : end);
      index = from;
    } else if (char === '/' && text[index + 1] === '*') {
      const end = text.indexOf('*/', index + 2);
      blank(index, end < 0 ? text.length : end + 2);
      index = from;
    } else if (char === ',' && closesNext(text, index + 1)) {
      blank(index, index + 1);
      index++;
    } else {
      index++;
    }
  }
  parts.push(text.slice(from));
  return parts.join('');
}

/** Whether only whitespace and comments separate this position from a closing bracket. */
function closesNext(text: string, index: number): boolean {
  while (index < text.length) {
    const char = text[index]!;
    if (char === ' ' || char === '\t' || char === '\n' || char === '\r') index++;
    else if (char === '/' && text[index + 1] === '/') {
      const end = text.indexOf('\n', index);
      if (end < 0) return false;
      index = end;
    } else if (char === '/' && text[index + 1] === '*') {
      const end = text.indexOf('*/', index + 2);
      if (end < 0) return false;
      index = end + 2;
    } else return char === '}' || char === ']';
  }
  return false;
}

function stringEnd(text: string, start: number): number {
  for (let index = start + 1; index < text.length; index++) {
    const char = text[index];
    if (char === '\\') index++;
    else if (char === '"' || char === '\n') return index;
  }
  return text.length;
}
