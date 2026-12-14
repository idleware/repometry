import { readToken, type Failure } from './xml-tokens.js';

interface XmlVisitor {
  open(name: string, attributes: ReadonlyMap<string, string>, parents: readonly string[], line: number): void;
  close(name: string, parents: readonly string[]): void;
  text(value: string, parents: readonly string[]): void;
}

export function readXml(input: string, rootName: string, invalid: (line: number, reason: string) => never, visitor: XmlVisitor): void {
  const text = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const parents: string[] = [];
  let root = false;
  let line = 1;
  let offset = 0;
  const fail: Failure = (reason, position = offset) => invalid(line + text.slice(offset, position).split('\n').length - 1, reason);
  while (offset < text.length) {
    const token = readToken(text, offset, fail);
    if (parents.length === 0) {
      if (token.kind === 'text' && token.value.trim()) {
        fail('expected a <' + rootName + '> root element', offset + text.slice(offset).search(/\S/));
      }
      if (token.kind === 'open') root = rootElement(token.name, root, rootName, fail);
    }
    visitToken(token, parents, line, visitor, invalid);
    for (; offset < token.end; offset++) if (text.charCodeAt(offset) === 10) line++;
  }
  if (parents.length) invalid(line, 'unclosed <' + parents.at(-1) + '>');
  if (!root) invalid(1, 'expected a <' + rootName + '> root element');
}

function rootElement(name: string, seen: boolean, rootName: string, fail: Failure): true {
  if (seen || name !== rootName) fail('expected a <' + rootName + '> root element');
  return true;
}

function visitToken(token: ReturnType<typeof readToken>, parents: string[], line: number, visitor: XmlVisitor,
  invalid: (line: number, reason: string) => never): void {
  switch (token.kind) {
    case 'open':
      visitor.open(token.name, token.attributes, parents, line);
      if (token.empty) visitor.close(token.name, parents);
      else parents.push(token.name);
      break;
    case 'close':
      if (parents.pop() !== token.name) invalid(line, 'unexpected </' + token.name + '>');
      visitor.close(token.name, parents);
      break;
    case 'text': visitor.text(token.value, parents); break;
  }
}
