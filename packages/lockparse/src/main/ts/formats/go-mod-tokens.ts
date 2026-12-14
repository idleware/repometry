/** The words and the trailing comment of one go.mod line. */

const interpreted = /"(?:[^"\\\r\n]|\\[^\r\n])*"/y;
const literal = /(?:[^\t \r()/'\x60"]|\/(?![/*]))+/y;

export function readLine(line: string): { items: string[]; comment: string } {
  const items: string[] = [];
  for (let position = 0; position < line.length;) {
    const char = line[position]!;
    if (char === ' ' || char === '\t' || char === '\r') {
      position++;
    } else if (line.startsWith('//', position)) {
      return { items, comment: line.slice(position + 2).trimStart() };
    } else if (line.startsWith('/*', position)) {
      throw new Error('Go manifests use line comments');
    } else if (char === '(' || char === ')') {
      items.push(char);
      position++;
    } else {
      const [word, end] = token(line, position, char);
      items.push(word);
      position = end;
    }
  }
  return { items, comment: '' };
}

function token(line: string, position: number, char: string): [string, number] {
  const grave = '\x60';
  if (char === grave) {
    const end = line.indexOf(grave, position + 1);
    if (end < 0) throw new Error('Unclosed go.mod string');
    return [line.slice(position + 1, end), end + 1];
  }
  const pattern = char === '"' ? interpreted : literal;
  pattern.lastIndex = position;
  const found = pattern.exec(line);
  if (found === null) throw new Error('Invalid go.mod token');
  const raw = found[0];
  return [char === '"' ? unquote(raw.slice(1, -1)) : raw, pattern.lastIndex];
}

const escapes = new Map([
  ['a', '\x07'], ['b', '\b'], ['f', '\f'], ['n', '\n'], ['r', '\r'], ['t', '\t'], ['v', '\x0b'], ['\\', '\\'], ['"', '"'],
]);

function unquote(raw: string): string {
  return raw.replace(/\\(?:([0-7]{3})|x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|(.))/g,
    (match, octal: string | undefined, byte: string | undefined, short: string | undefined, long: string | undefined) => {
      if (octal !== undefined) {
        const point = Number.parseInt(octal, 8);
        if (point < 256) return String.fromCharCode(point);
        throw new Error('Invalid go.mod byte escape');
      }
      const hex = byte ?? short ?? long;
      if (hex !== undefined) {
        const point = Number.parseInt(hex, 16);
        if ((point >= 0xd800 && point <= 0xdfff) || point > 0x10ffff) throw new Error('Invalid go.mod Unicode escape');
        return String.fromCodePoint(point);
      }
      // The last alternative matched: a backslash and one character.
      const escaped = escapes.get(match.slice(1));
      if (escaped === undefined) throw new Error('Invalid go.mod escape');
      return escaped;
    });
}
