export function startsComment(source: string, index: number): boolean {
  return source[index] === '#' && (index === 0 || /\s/.test(source[index - 1]!));
}

function opensQuotedScalar(source: string, index: number, char: string): boolean {
  return (char === '"' || char === "'") && /(?:^|[[{,:])$/.test(source.slice(0, index).trimEnd());
}

/** The index of the quote that closes a scalar whose opening quote precedes `source`, or -1. */
export function closing(source: string, quote: string): number {
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (quote === '"' && char === '\\') index++;
    else if (char === quote) {
      if (quote === "'" && source[index + 1] === "'") index++;
      else return index;
    }
  }
  return -1;
}

export function balanced(source: string): boolean {
  let depth = 0;
  for (let index = 0; index < source.length; index++) {
    const char = source[index]!;
    if (opensQuotedScalar(source, index, char)) {
      const close = closing(source.slice(index + 1), char);
      if (close < 0) return false;
      index += close + 1;
      continue;
    }
    if (startsComment(source, index)) {
      index = source.indexOf('\n', index);
      if (index < 0) break;
      continue;
    }
    depth += Number('[{'.includes(char)) - Number(']}'.includes(char));
  }
  return depth <= 0;
}

const escapes: Readonly<Record<string, string>> = {
  '0': '\0', a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r', e: '\x1b', N: '\x85', _: '\xa0', L: ' ', P: ' ',
};

/** The value of a quoted scalar body: line breaks fold to spaces, double-quoted escapes are decoded. */
export function cook(body: string, quote: string): string {
  const folded = body.replace(/[ \t]*\n[ \t]*/g, ' ');
  return quote === '"' ? unescape(folded) : folded.replaceAll("''", "'");
}

export function unescape(text: string): string {
  return text.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|[\s\S])/g, (_, code: string) => {
    if (code.length === 1) return escapes[code] ?? code;
    const point = parseInt(code.slice(1), 16);
    return point <= 0x10ffff ? String.fromCodePoint(point) : code;
  });
}
