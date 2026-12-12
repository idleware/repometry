export interface Fragment {
  readonly text: string;
  readonly line: number;
}

export interface Scalar {
  readonly kind: 'scalar';
  readonly value: string;
  readonly line: number;
  readonly fragments: readonly Fragment[];
}

export interface Mapping {
  readonly kind: 'map';
  readonly line: number;
  readonly entries: readonly Entry[];
}

export interface Sequence {
  readonly kind: 'list';
  readonly line: number;
  readonly items: readonly YamlNode[];
}

export type YamlNode = Scalar | Mapping | Sequence;

export interface Entry {
  readonly key: string;
  readonly line: number;
  readonly value: YamlNode;
}

export function scalar(value: string, line: number, fragments: readonly Fragment[] = []): Scalar {
  return { kind: 'scalar', value, line, fragments };
}

export function entriesOf(node: YamlNode | undefined): readonly Entry[] {
  return node?.kind === 'map' ? node.entries : [];
}

export function entryOf(node: YamlNode | undefined, key: string): Entry | undefined {
  return entriesOf(node).find(entry => entry.key === key);
}

export function valueOf(node: YamlNode | undefined, key: string): YamlNode | undefined {
  return entryOf(node, key)?.value;
}

export function textOf(node: YamlNode | undefined): string | undefined {
  return node?.kind === 'scalar' ? node.value : undefined;
}

export function itemsOf(node: YamlNode | undefined): readonly YamlNode[] {
  return node?.kind === 'list' ? node.items : [];
}
