// Writes an inventory as an index and its parts; dependency-table.ts reads them back.
import { byId, byName, byPackage, compare, dependencyIndexSchema, dependencyPartSchema, flags, licenseSources } from './dependency-table-format.js';
import type { DependencyAsset, DependencyPackage } from './inspection-details-model.js';

type Input = DependencyAsset['inputs'][number];
type Graph = NonNullable<Input['lockfile']>;
/** An inventory as files: the index the inspection names, and its parts by name. */
export interface DependencyFiles {
  readonly index: string;
  readonly parts: ReadonlyMap<string, string>;
}

/** A package ends its part where its name hashes to zero modulo this: parts hold this many packages on average. */
const partLength = 64;
const quoted: Readonly<Record<string, string>> = { '\\': '\\\\', '\t': '\\t', '\n': '\\n', '\r': '\\r' };
const special = /[\\\t\n\r]/;
const specials = /[\\\t\n\r]/g;
/** Each flag a package sets when its test holds. */
const packageBits: readonly (readonly [flag: number, test: (item: DependencyPackage) => unknown])[] = [
  [flags.directRecorded, item => item.direct !== undefined],
  [flags.direct, item => item.direct],
  [flags.hasIntegrity, item => item.hasIntegrity],
  [flags.noIntegrity, item => item.hasIntegrity !== undefined && !item.hasIntegrity],
  [flags.installScripts, item => item.installScripts],
  [flags.noInstallScripts, item => item.installScripts !== undefined && !item.installScripts],
  [flags.deprecated, item => item.deprecated !== undefined],
  [flags.overlongLicense, item => item.overlongLicense],
  [flags.emptyVersion, item => item.version === ''],
  ...licenseSources.map(([flag, source]) => [flag, (item: DependencyPackage) => item.licenseSource === source] as const),
];

/** A field as written: most hold none of the characters to escape, so they are tested before they are rewritten. */
function field(value: string | number | undefined): string {
  const text = value === undefined ? '' : String(value);
  return special.test(text) ? text.replace(specials, key => quoted[key]!) : text;
}

function row(...fields: readonly (string | number | undefined)[]): string {
  let text = field(fields[0]);
  for (let index = 1; index < fields.length; index++) text += '\t' + field(fields[index]);
  return text;
}

function section(name: string, rows: readonly string[]): string[] {
  return [row(name, rows.length), ...rows];
}

function table(values: readonly (string | undefined)[]) {
  const entries = [...new Set(values.filter((value): value is string => value !== undefined))].sort(compare);
  const indexes = new Map<string | undefined, number>(entries.map((value, index) => [value, index]));
  return { entries, index: (value: string | undefined) => indexes.get(value) };
}

function packageFlags(item: DependencyPackage): number | undefined {
  return packageBits.reduce((bits, [flag, test]) => test(item) ? bits | flag : bits, 0) || undefined;
}

/** The lockfile's own order, which the parts follow. */
function byLine(left: DependencyPackage, right: DependencyPackage): number {
  return left.line - right.line || left.endLine - right.endLine || byPackage(left, right);
}

function sourceKey(item: DependencyPackage): string | undefined {
  return item.source === undefined ? undefined : row(item.source);
}

function groupKey(item: DependencyPackage): string | undefined {
  return item.groups.length ? row(...item.groups) : undefined;
}

function licenseKey(item: DependencyPackage): string | undefined {
  return item.license === undefined ? undefined : row(item.license, item.licenseKind);
}

/** FNV-1a over the name's UTF-16 code units: the same cuts on every platform and in every release of this format. */
function endsPart(name: string): boolean {
  let hash = 0x811c9dc5;
  for (let index = 0; index < name.length; index++) hash = Math.imul(hash ^ name.charCodeAt(index), 0x01000193) >>> 0;
  return hash % partLength === 0;
}

/** Runs of packages in line order, each ending with a package whose name ends a part, or with the lockfile. */
function runs(packages: readonly DependencyPackage[]): DependencyPackage[][] {
  const result: DependencyPackage[][] = [];
  let current: DependencyPackage[] = [];
  for (const item of packages) {
    current.push(item);
    if (endsPart(item.name)) {
      result.push(current);
      current = [];
    }
  }
  if (current.length) result.push(current);
  return result;
}

/**
 * Each id's first package in line order: the one whose part carries the edges from that id. An edge's target is named
 * by its package name where one package with an id has that name, so it stays the same while the target's version
 * changes; otherwise by its id.
 */
function graphReferences(packages: readonly DependencyPackage[]) {
  const owners = new Map<string, DependencyPackage>();
  const names = new Map<string, DependencyPackage | null>();
  for (const item of packages) {
    if (item.id === undefined) continue;
    if (!owners.has(item.id)) owners.set(item.id, item);
    names.set(item.name, names.has(item.name) ? null : item);
  }
  const target = (id: string): string => {
    const owner = owners.get(id);
    return owner !== undefined && names.get(owner.name) === owner ? byName + owner.name : byId + id;
  };
  return { owners, target };
}

/** The targets of each node's edges in their recorded order, which decides the chain the page shows for a package. */
function edgesByNode(graph: Graph | undefined): Map<string, string[]> {
  const children = new Map<string, string[]>();
  for (const { from, to } of graph?.edges ?? []) {
    const list = children.get(from);
    if (list) list.push(to);
    else children.set(from, [to]);
  }
  return children;
}

/** How many leading code units two ids share, never splitting a surrogate pair, so a part's ids are written by suffix. */
function sharedPrefix(left: string, right: string): number {
  let shared = 0;
  while (shared < left.length && shared < right.length && left.charCodeAt(shared) === right.charCodeAt(shared)) shared++;
  const last = right.charCodeAt(shared - 1);
  return shared > 0 && last >= 0xd800 && last <= 0xdbff ? shared - 1 : shared;
}

function encodePart(packages: readonly DependencyPackage[], edges: ReadonlyMap<number, readonly string[]>): string {
  const kinds = table(packages.map(sourceKey));
  const groups = table(packages.map(groupKey));
  const licenses = table(packages.map(licenseKey));
  let end = packages[0]!.line - 1;
  let previousGap = 0;
  const rows = packages.map(item => {
    const gap = item.line - end - 1;
    end = item.endLine;
    const written = gap === previousGap ? undefined : gap;
    previousGap = gap;
    return row(item.name, item.version, kinds.index(sourceKey(item)), groups.index(groupKey(item)), licenses.index(licenseKey(item)),
      packageFlags(item), written, item.endLine - item.line + 1);
  });
  let previousId = '';
  const extras = packages.flatMap(({ id, deprecated }, index) => {
    if (id === undefined && deprecated === undefined) return [];
    if (id === undefined) return [row(index, undefined, undefined, deprecated)];
    const shared = sharedPrefix(previousId, id);
    previousId = id;
    return [row(index, shared || undefined, id.slice(shared), deprecated)];
  });
  return [
    dependencyPartSchema,
    ...section('sources', kinds.entries),
    ...section('groups', groups.entries),
    ...section('licenses', licenses.entries),
    ...section('packages', rows),
    ...section('extras', extras),
    ...section('edges', [...edges].map(([index, targets]) => row(index, ...targets))),
    '',
  ].join('\n');
}

function encodeInput(input: Input, name: (part: string) => string, parts: Map<string, string>): string[] {
  const packages = [...input.packages].sort(byLine);
  const { osi, other, unknown } = input.licenseKinds;
  const graph = input.lockfile;
  const children = edgesByNode(graph);
  const { owners, target } = graphReferences(packages);
  const partRows = runs(packages).map(run => {
    const edges = new Map<number, string[]>();
    run.forEach((item, index) => {
      const targets = item.id === undefined || owners.get(item.id) !== item ? undefined : children.get(item.id);
      if (targets) edges.set(index, targets.map(target));
    });
    const text = encodePart(run, edges);
    const key = name(text);
    parts.set(key, text);
    return row(key, run[0]!.line);
  });
  // Edges from a root that is no package stay in the index; one from an unknown node names no root, and fails to decode.
  const rootEdges = [...children].filter(([from]) => !owners.has(from))
    .map(([from, targets]) => row(graph!.roots.indexOf(from), ...targets.map(target)));
  const advisoryLinks = packages.flatMap(({ advisories }, index) => advisories?.length ? [row(index, ...advisories)] : []);
  return [
    ...section('input', [row(input.path, input.ecosystem, input.format, input.unverified ? 1 : undefined, osi, other, unknown)]),
    ...section('facts', input.facts.map(fact => row(fact))),
    ...section('losses', table(graph?.losses.map(loss => row(loss)) ?? []).entries),
    ...section('group-counts', input.groups.map(({ name: group, count }) => row(group, count))),
    ...section('graph', graph === undefined ? [] : [row(graph.format, graph.ecosystem)]),
    ...graph === undefined ? [] : [...section('roots', graph.roots.map(id => row(id))), ...section('root-edges', rootEdges)],
    ...section('parts', partRows),
    ...section('advisory-links', advisoryLinks),
  ];
}

/**
 * The index and its parts. `name` names a part by its text, a SHA-256 in hex for the export; an index lists parts by
 * that name and the parts sit beside it as `<name>.tsv`. Commit identity lives in the inspection that points to the index.
 */
export function encodeDependencyAsset(asset: DependencyAsset, name: (part: string) => string): DependencyFiles {
  const parts = new Map<string, string>();
  const advisories = asset.advisories === undefined ? [] : section('advisories', asset.advisories.map(item =>
    row(item.id, item.alias, item.level, item.cvss === undefined ? '' : item.cvss.toFixed(1), item.summary, item.url, ...item.fixed)));
  const inputs = asset.inputs.flatMap(input => encodeInput(input, name, parts));
  return { index: [dependencyIndexSchema, asset.schema, ...advisories, row('inputs', asset.inputs.length), ...inputs, ''].join('\n'), parts };
}
