import { isToken, statements, unsupported } from './bundler-gemfile-tokens.js';
import type { Token } from './bundler-gemfile-tokens.js';

type Literal = string | readonly string[] | boolean | null;
interface Arguments {
  readonly positional: Literal[];
  readonly options: Map<string, Literal>;
}

interface Block {
  readonly labels: string[];
  readonly platform: boolean;
}

interface Declarations {
  readonly blocks: Block[];
  readonly groups: Map<string, Set<string>>;
}

const keywords = new Map<string, Literal>([['true', true], ['false', false], ['nil', null]]);
const scalars = new Set<Token['kind']>(['text', 'symbol']);
const openBlocks = new Set(['group', 'source', 'platforms', 'platform', 'git', 'path']);
const platforms = ['platform', 'platforms'];
const leafStatements = new Set(['source', 'ruby', 'gemspec']);

export function literalGemGroups(text: string): ReadonlyMap<string, ReadonlySet<string>> {
  const declarations: Declarations = { blocks: [], groups: new Map() };
  for (const row of statements(text)) declare(declarations, row);
  if (declarations.blocks.length > 0) throw unsupported();
  return declarations.groups;
}

function declare(declarations: Declarations, row: readonly Token[]): void {
  const keyword = row[0];
  if (keyword?.kind !== 'word') throw unsupported();
  if (keyword.value === 'end' && row.length === 1) return closeBlock(declarations.blocks);
  const opens = isToken(row.at(-1), 'word', 'do');
  const args = argumentsOf(row.slice(1, opens ? -1 : undefined));
  if (opens) openBlock(declarations.blocks, keyword.value, args);
  else if (keyword.value === 'gem') declareGem(declarations, args);
  else if (!leafStatements.has(keyword.value)) throw unsupported();
}

function closeBlock(blocks: Block[]): void {
  if (blocks.pop() === undefined) throw unsupported();
}

function openBlock(blocks: Block[], keyword: string, args: Arguments): void {
  if (!openBlocks.has(keyword) || blocks.length === 64) throw unsupported();
  blocks.push({ labels: keyword === 'group' ? groupLabels(args.positional) : [], platform: platforms.includes(keyword) });
}

function declareGem({ blocks, groups }: Declarations, { positional, options }: Arguments): void {
  const name = positional[0];
  if (typeof name !== 'string' || !/^[A-Za-z0-9_.-]+$/.test(name)) throw unsupported();
  if (blocks.some(block => block.platform) || platforms.some(option => options.has(option))) return;
  const literals = groupLabels([(options.get('groups') || options.get('group')) ?? []].flat());
  const declared = [...blocks.flatMap(block => block.labels), ...literals];
  groups.set(name, new Set([...(groups.get(name) ?? []), ...(declared.length ? declared : ['default'])]));
}

function groupLabels(values: readonly Literal[]): string[] {
  return values.map(value => {
    if (typeof value !== 'string' || value === '') throw unsupported();
    return value;
  });
}

function argumentsOf(input: readonly Token[]): Arguments {
  const tokens = unwrap(input);
  const positional: Literal[] = [];
  const options = new Map<string, Literal>();
  for (let index = 0; index < tokens.length;) {
    const [name, literal, end] = namedArgument(tokens, index);
    if (name === undefined) positional.push(literal);
    else options.set(name, literal);
    index = separator(tokens, end);
  }
  return { positional, options };
}

function unwrap(tokens: readonly Token[]): readonly Token[] {
  if (tokens[0]?.value !== '(') return tokens;
  if (tokens.at(-1)?.value !== ')') throw unsupported();
  return tokens.slice(1, -1);
}

function separator(tokens: readonly Token[], index: number): number {
  if (index >= tokens.length) return index;
  if (tokens[index]!.value !== ',') throw unsupported();
  return index + 1;
}

function namedArgument(tokens: readonly Token[], index: number): [string | undefined, Literal, number] {
  const token = tokens[index]!;
  return token.kind === 'option' ? [token.value, ...argument(tokens, index + 1)] : [undefined, ...argument(tokens, index)];
}

function argument(tokens: readonly Token[], index: number): [Literal, number] {
  const token = tokens[index];
  const literal = token === undefined ? undefined : scalar(token);
  if (literal !== undefined) return [literal, index + 1];
  if (token?.value === '[') return array(tokens, index);
  throw unsupported();
}

function scalar({ kind, value }: Token): Literal | undefined {
  if (scalars.has(kind)) return value;
  return kind === 'word' ? keywords.get(value) : undefined;
}

/** Reads `[item, item, ...]` with an optional trailing comma. */
function array(tokens: readonly Token[], start: number): [readonly string[], number] {
  const end = tokens.findIndex((token, index) => index > start && isToken(token, 'punctuation', ']'));
  const items = tokens.slice(start + 1, end);
  if (end < 0 || !items.every((token, index) => index % 2 ? isToken(token, 'punctuation', ',') : scalars.has(token.kind))) {
    throw unsupported();
  }
  return [items.filter((_, index) => index % 2 === 0).map(token => token.value), end + 1];
}
