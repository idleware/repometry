// A line-based reader for the YAML subset that workflow files use: block mappings and sequences by indentation,
// plain, quoted and block scalars, single-line or multi-line flow collections, comments, anchors and aliases.
// Every node keeps the line it starts on, and scalars keep their source lines so expressions can be located.

import { unescape } from './actions-yaml-scalar.js';
import { indentOf, YamlScalarReader } from './actions-yaml-multiline.js';
import { scalar, type Entry, type Mapping, type Sequence, type YamlNode } from './actions-yaml-node.js';

export { entriesOf, entryOf, itemsOf, textOf, valueOf } from './actions-yaml-node.js';
export type { Entry, Scalar, YamlNode } from './actions-yaml-node.js';

interface Line {
  readonly indent: number;
  readonly text: string;
  readonly line: number;
}

const keyPattern = /^(?:"((?:[^"\\]|\\.)*)"|'((?:[^']|'')*)'|([^\s#"'&*!|>%@`,[\]{}?:-][^#]*?|[?:-][^\s#][^#]*?))[ \t]*:(?=\s|$)/;
const propertyPattern = /^([&!])(\S*)(?:\s+|$)/;

function isItem(text: string): boolean {
  return /^-(?:\s|$)/.test(text);
}

class YamlReader extends YamlScalarReader {
  private readonly anchors = new Map<string, YamlNode>();

  read(): YamlNode {
    return this.node(-1) ?? scalar('', 1);
  }

  /** The next line with content; blank lines, comment lines and document markers are skipped. */
  private peek(): Line | undefined {
    for (; this.position < this.lines.length; this.position++) {
      const raw = this.lines[this.position]!;
      const text = raw.trim();
      if (text === '' || text.startsWith('#') || /^(?:(?:---|\.\.\.)(?:\s|$)|%)/.test(raw)) continue;
      return { indent: indentOf(raw), text, line: this.position + 1 };
    }
    return undefined;
  }

  private node(parent: number): YamlNode | undefined {
    const next = this.peek();
    if (next === undefined || next.indent <= parent) return undefined;
    if (isItem(next.text)) return this.sequence(next.indent, next.line);
    if (keyPattern.test(next.text)) return this.mapping(next.indent, next.line);
    this.position++;
    return this.inline(next.text, parent, next.line, false);
  }

  private sequence(indent: number, line: number): Sequence {
    const items: YamlNode[] = [];
    for (let next = this.peek(); next !== undefined && next.indent >= indent; next = this.peek()) {
      if (next.indent > indent) {
        this.position++; // A line no node owns: skip it rather than end the document.
        continue;
      }
      if (!isItem(next.text)) break;
      // Blank out the dash so the item content reads as a node indented past the sequence.
      const raw = this.lines[this.position]!;
      this.lines[this.position] = `${raw.slice(0, indent)} ${raw.slice(indent + 1)}`;
      items.push(this.node(indent) ?? scalar('', next.line));
    }
    return { kind: 'list', line, items };
  }

  private mapping(indent: number, line: number): Mapping {
    const entries: Entry[] = [];
    for (let next = this.peek(); next !== undefined && next.indent >= indent; next = this.peek()) {
      if (next.indent > indent) {
        this.position++;
        continue;
      }
      const key = keyPattern.exec(next.text);
      if (key === null) break;
      this.position++;
      const name = key[1] !== undefined ? unescape(key[1]) : key[2] !== undefined ? key[2].replaceAll("''", "'") : key[3]!.trimEnd();
      entries.push({ key: name, line: next.line, value: this.inline(next.text.slice(key[0].length), indent, next.line, true) });
    }
    return { kind: 'map', line, entries };
  }

  /** The value written after `key:` or `- `; `owner` is the indent its continuation lines must exceed. */
  private inline(text: string, owner: number, line: number, mapValue: boolean): YamlNode {
    let rest = text.trim();
    let anchor: string | undefined;
    for (let property = propertyPattern.exec(rest); property !== null && rest !== ''; property = propertyPattern.exec(rest)) {
      if (property[1] === '&') anchor = property[2];
      rest = rest.slice(property[0].length);
    }
    const node = this.value(rest, owner, line, mapValue);
    if (anchor) this.anchors.set(anchor, node);
    return node;
  }

  private value(text: string, owner: number, line: number, mapValue: boolean): YamlNode {
    if (text === '' || text.startsWith('#')) return this.nested(owner, line, mapValue);
    const alias = /^\*(\S+)(?:\s+#.*)?$/.exec(text);
    if (alias) return this.anchors.get(alias[1]!) ?? scalar(text, line, [{ text, line }]);
    if (/^[|>](?:[1-9][+-]?|[+-][1-9]?)?(?:\s+#.*)?$/.test(text)) return this.block(text, owner, line);
    if (text.startsWith('[') || text.startsWith('{')) return this.flow(text, owner, line);
    if (text.startsWith('"') || text.startsWith("'")) return this.quoted(text, owner, line);
    return this.plain(text, owner, line);
  }

  private nested(owner: number, line: number, mapValue: boolean): YamlNode {
    const next = this.peek();
    if (next !== undefined && next.indent > owner) return this.node(owner) ?? scalar('', line);
    // A sequence may sit at the same indent as the key that owns it.
    if (mapValue && next !== undefined && next.indent === owner && isItem(next.text)) return this.sequence(owner, next.line);
    return scalar('', line);
  }
}

export function readYaml(text: string): YamlNode {
  return new YamlReader(text).read();
}
