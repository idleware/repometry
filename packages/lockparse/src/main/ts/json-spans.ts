export function pointer(path: readonly (string | number)[]): string {
  return path.map(segment => typeof segment === 'number' ? '#' + segment : JSON.stringify(segment)).join('');
}

interface Span {
  readonly line: number;
  readonly endLine: number;
}

interface Frame {
  readonly path: string | undefined;
  readonly line: number;
  readonly array: boolean;
  index: number;
  key: string;
  keyLine: number;
  expectKey: boolean;
}

/**
 * Find the lines of the wanted values in JSON text that JSON.parse has already accepted. A member starts on the line
 * of its key and ends on the line where its value ends. Only paths up to `depth` keys deep are tracked.
 */
export function locateJsonSpans(text: string, wanted: ReadonlySet<string>, depth: number): ReadonlyMap<string, Span> {
  const spans = new Map<string, Span>();
  const stack: Frame[] = [];
  let line = 1;
  const child = (): { path: string | undefined; line: number } => {
    const parent = stack.at(-1);
    if (!parent) return { path: '', line };
    const path = parent.path === undefined || stack.length > depth ? undefined
      : parent.path + (parent.array ? `#${parent.index}` : JSON.stringify(parent.key));
    return { path, line: parent.array ? line : parent.keyLine };
  };
  const scalar = (): void => {
    const { path, line: start } = child();
    if (path !== undefined && wanted.has(path)) spans.set(path, { line: start, endLine: line });
  };
  for (let index = 0; index < text.length;) {
    const char = text[index]!;
    if (char === '\n') line++;
    if (char === '\n' || char === ' ' || char === '\t' || char === '\r' || char === ':') {
      index++;
    } else if (char === ',') {
      const parent = stack.at(-1);
      if (parent?.array) parent.index++;
      else if (parent) parent.expectKey = true;
      index++;
    } else if (char === '"') {
      const end = stringEnd(text, index);
      const parent = stack.at(-1);
      if (parent && !parent.array && parent.expectKey) {
        const raw = text.slice(index + 1, end);
        parent.key = raw.includes('\\') ? JSON.parse(text.slice(index, end + 1)) as string : raw;
        parent.keyLine = line;
        parent.expectKey = false;
      } else {
        scalar();
      }
      index = end + 1;
    } else if (char === '{' || char === '[') {
      const { path, line: start } = child();
      stack.push({ path, line: start, array: char === '[', index: 0, key: '', keyLine: line, expectKey: char === '{' });
      index++;
    } else if (char === '}' || char === ']') {
      const frame = stack.pop();
      if (frame?.path !== undefined && wanted.has(frame.path)) spans.set(frame.path, { line: frame.line, endLine: line });
      index++;
    } else {
      scalar();
      while (index < text.length && !/[\s,\]}]/.test(text[index]!)) index++;
    }
  }
  return spans;
}

function stringEnd(text: string, start: number): number {
  for (let from = start + 1; ;) {
    const quote = text.indexOf('"', from);
    if (quote < 0) return text.length;
    let slashes = 0;
    while (text[quote - 1 - slashes] === '\\') slashes++;
    if (slashes % 2 === 0) return quote;
    from = quote + 1;
  }
}
