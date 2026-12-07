// Which colours a file's lines get, and the nodes that draw them.
import { element } from './viewer-dom.js';
import { formatTokenizer } from './viewer-format-scanners.js';
import { languageIdOf, syntaxOf } from './viewer-languages.js';
import { tokenizer } from './viewer-tokenizer.js';
import type { Run } from './viewer-tokenizer.js';

/**
 * How a file's lines are coloured, in this order of choice: by the syntax its language declares, with the data
 * scanner; otherwise by the viewer's own scanner for its language id (JSON, YAML, TOML, Markdown, HTML, Vue, Svelte,
 * shell, and the lockfiles written in one of these data formats); otherwise as plain text.
 */
export function sourceTokenizer(path: string): (line: string) => Run[] {
  const syntax = syntaxOf(path);
  return syntax ? tokenizer(syntax) : formatTokenizer(languageIdOf(path), path) ?? tokenizer(undefined);
}

/** A line's runs as nodes: coloured spans and plain text. */
export function runNodes(lineRuns: readonly Run[]): Node[] {
  return lineRuns.map(([kind, value]) => kind ? element('span', `tok-${kind}`, value) : document.createTextNode(value));
}

/** Highlights a file's lines, or a snippet of them, by the syntax of the file's language. */
export function highlighter(path: string): (line: string) => Node[] {
  const tokenize = sourceTokenizer(path);
  return line => runNodes(tokenize(line));
}
