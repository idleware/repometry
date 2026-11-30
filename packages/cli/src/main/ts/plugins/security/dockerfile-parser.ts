export interface Instruction {
  /** Upper-cased instruction name. */
  readonly keyword: string;
  /** Arguments with line continuations joined and continued comment lines removed. */
  readonly args: string;
  readonly line: number;
  readonly endLine: number;
  /** Heredoc bodies in the order of their markers. */
  readonly heredocs: readonly string[];
}

const directive = /^#[ \t]*([A-Za-z][A-Za-z0-9]*)[ \t]*=[ \t]*(.+?)[ \t]*$/;
const directives = new Set(['syntax', 'escape', 'check']);
const heredocInstructions = new Set(['ADD', 'COPY', 'RUN']);

export function parseDockerfile(text: string): { readonly escape: string; readonly instructions: readonly Instruction[] } {
  const lines = text.split(/\r\n|\r|\n/);
  const escape = escapeOf(lines);
  const continuation = new RegExp(`${escape === '`' ? '`' : '\\\\'}[ \\t]*$`);
  const instructions: Instruction[] = [];
  for (let index = 0; index < lines.length;) {
    if (isIgnorable(lines[index]!)) {
      index++;
      continue;
    }
    const line = index + 1;
    const logical = logicalLine(lines, index, continuation);
    index = logical.end + 1;
    const match = /^\s*(\S+)\s*(.*)$/s.exec(logical.text);
    if (match === null) continue;
    const keyword = match[1]!.toUpperCase();
    const args = match[2]!.trim();
    const markers = heredocInstructions.has(keyword) ? heredocMarkers(args) : [];
    const heredocs = markers.map(marker => {
      const body = heredocBody(lines, index, marker);
      index = body.next;
      return body.text;
    });
    instructions.push({ keyword, args, line, endLine: index, heredocs });
  }
  return { escape, instructions };
}

function logicalLine(lines: readonly string[], start: number, continuation: RegExp): { text: string; end: number } {
  let end = start;
  let text = '';
  for (;;) {
    const physical = lines[end]!;
    const match = continuation.exec(physical);
    if (match === null) return { text: text + physical, end };
    text += physical.slice(0, match.index);
    let next = end + 1;
    while (next < lines.length && isIgnorable(lines[next]!)) next++;
    if (next >= lines.length) return { text, end };
    end = next;
  }
}

function heredocBody(lines: readonly string[], start: number, { name, chomp }: ReturnType<typeof heredocMarkers>[number]) {
  const body: string[] = [];
  let next = start;
  while (next < lines.length) {
    const raw = lines[next++]!;
    const line = chomp ? raw.replace(/^\t+/, '') : raw;
    if (line === name) break;
    body.push(line);
  }
  return { text: body.join('\n'), next };
}

/** Parser directives are only read from the leading comment lines, before any blank line, comment or instruction. */
function escapeOf(lines: readonly string[]): string {
  let escape = '\\';
  for (const line of lines) {
    const match = directive.exec(line.trim());
    if (match === null || !directives.has(match[1]!.toLowerCase())) break;
    if (match[1]!.toLowerCase() === 'escape' && (match[2] === '`' || match[2] === '\\')) escape = match[2];
  }
  return escape;
}

function isIgnorable(line: string): boolean {
  const trimmed = line.trim();
  return trimmed === '' || trimmed.startsWith('#');
}

/** Heredoc markers start a word, as in BuildKit: `<<EOF`, `<<-EOF` or `<<"EOF"`, but not `<<<` or a quoted `"<<EOF"`. */
function heredocMarkers(args: string): { readonly name: string; readonly chomp: boolean }[] {
  return rawWords(args).flatMap(word => {
    const match = /^\d*<<(-?)([^<]+)$/.exec(word);
    const name = match?.[2]!.replace(/["'\\]/g, '');
    return match && name ? [{ name, chomp: match[1] === '-' }] : [];
  });
}

/** Split on unquoted whitespace and keep quotes and escapes as written. */
export function rawWords(text: string): string[] {
  const result: string[] = [];
  let word = '';
  let quote = '';
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quote === '' && /\s/.test(char)) {
      if (word !== '') result.push(word);
      word = '';
      continue;
    }
    word += char;
    if (quote === '' && (char === '"' || char === "'")) quote = char;
    else if (char === quote) quote = '';
    else if (char === '\\' && quote !== "'" && index + 1 < text.length) word += text[++index];
  }
  if (word !== '') result.push(word);
  return result;
}

/** Split Dockerfile arguments into words with quotes removed and the escape character applied. */
export function words(text: string, escape: string): string[] {
  const result: string[] = [];
  let word = '';
  let quote = '';
  let started = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quote !== '') {
      index = quotedWord(index, char);
      continue;
    }
    if (/\s/.test(char)) {
      if (started) result.push(word);
      word = '';
      started = false;
      continue;
    }
    started = true;
    if (char === '"' || char === "'") quote = char;
    else if (char === escape && index + 1 < text.length) word += text[++index];
    else word += char;
  }
  if (started) result.push(word);
  return result;

  function quotedWord(index: number, char: string): number {
    if (char === quote) quote = '';
    else if (quote === '"' && char === escape && ['"', '$', escape].includes(text[index + 1] ?? '')) word += text[++index];
    else word += char;
    return index;
  }
}

export function jsonArray(text: string): string[] | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) && value.every((item): item is string => typeof item === 'string') ? value : undefined;
  } catch {
    return undefined;
  }
}
