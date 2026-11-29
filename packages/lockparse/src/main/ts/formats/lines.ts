export interface Line {
  readonly text: string;
  readonly offset: number;
}

export function* readLines(text: string): Generator<Line, void> {
  let offset = 0;
  let position = 0;
  while (position < text.length) {
    const next = text.indexOf('\n', position);
    const end = next < 0 ? text.length : next;
    const last = text[end - 1] === '\r' ? end - 1 : end;
    yield { text: text.slice(position, last), offset: offset++ };
    position = end + 1;
  }
}
