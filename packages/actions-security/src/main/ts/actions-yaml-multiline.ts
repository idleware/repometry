import { FlowReader } from './actions-yaml-flow.js';
import { balanced, closing, cook } from './actions-yaml-scalar.js';
import { scalar, type Fragment, type Scalar, type YamlNode } from './actions-yaml-node.js';

export function indentOf(raw: string): number {
  return raw.length - raw.trimStart().length;
}

/** Scalar continuations consume physical lines from the same cursor as the collection reader. */
export class YamlScalarReader {
  protected position = 0;
  protected readonly lines: string[];

  constructor(text: string) {
    this.lines = text.split(/\r\n|\r|\n/);
  }

  protected block(header: string, owner: number, line: number): Scalar {
    const explicit = Number(/[1-9]/.exec(header)?.[0] ?? 0);
    let indent = explicit > 0 ? Math.max(owner, 0) + explicit : undefined;
    const fragments: Fragment[] = [];
    let last = -1;
    for (let index = this.position; index < this.lines.length; index++) {
      const raw = this.lines[index]!;
      if (raw.trim() === '') continue;
      const depth = indentOf(raw);
      if (indent === undefined && depth > owner) indent = depth;
      if (indent === undefined || depth < indent) break;
      appendBlankLines(fragments, last, index);
      fragments.push({ text: raw.slice(indent), line: index + 1 });
      last = index;
    }
    if (last >= 0) this.position = last + 1;
    const joined = fragments.map(fragment => fragment.text).join('\n');
    return scalar(header.startsWith('|') ? joined : joined.replace(/([^\n])\n(?=\S)/g, '$1 '), line, fragments);
  }

  protected plain(text: string, owner: number, line: number): Scalar {
    const first = uncomment(text);
    const fragments: Fragment[] = [{ text: first.text, line }];
    for (let ended = first.commented; !ended;) {
      let index = this.position;
      while (index < this.lines.length && this.lines[index]!.trim() === '') index++;
      const raw = this.lines[index];
      if (raw === undefined || indentOf(raw) <= owner || raw.trim().startsWith('#')) break;
      const next = uncomment(raw.trim());
      fragments.push({ text: next.text, line: index + 1 });
      this.position = index + 1;
      ended = next.commented;
    }
    return scalar(fragments.map(fragment => fragment.text).join(' '), line, fragments);
  }

  protected quoted(text: string, owner: number, line: number): Scalar {
    const quote = text[0]!;
    const fragments: Fragment[] = [{ text, line }];
    let source = text.slice(1);
    let close = closing(source, quote);
    while (close < 0 && this.position < this.lines.length) {
      const raw = this.lines[this.position]!;
      if (raw.trim() !== '' && indentOf(raw) <= owner) break;
      this.position++;
      fragments.push({ text: raw.trim(), line: this.position });
      source += `\n${raw.trim()}`;
      close = closing(source, quote);
    }
    return scalar(cook(close < 0 ? source : source.slice(0, close), quote), line, fragments);
  }

  protected flow(text: string, owner: number, line: number): YamlNode {
    let source = text;
    while (!balanced(source) && this.position < this.lines.length) {
      const raw = this.lines[this.position]!;
      if (raw.trim() !== '' && indentOf(raw) <= owner) break;
      source += `\n${raw}`;
      this.position++;
    }
    return new FlowReader(source, line).read();
  }
}

function uncomment(text: string): { readonly text: string; readonly commented: boolean } {
  const comment = /(?:^|[ \t])#/.exec(text);
  return comment ? { text: text.slice(0, comment.index).trimEnd(), commented: true } : { text: text.trimEnd(), commented: false };
}

function appendBlankLines(fragments: Fragment[], last: number, next: number): void {
  if (last < 0) return;
  for (let blank = last + 1; blank < next; blank++) fragments.push({ text: '', line: blank + 1 });
}
