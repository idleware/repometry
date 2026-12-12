// An inspection's dependency inventory on the wire: one small index per inventory and content-addressed parts the
// indexes share. A part is a run of one lockfile's packages in line order, cut where a package name's hash says, so the
// cuts stay put from commit to commit and a lockfile change rewrites only the runs it touches. A part names no lockfile,
// no absolute line and no other part: the index places it, so the same run in another commit or lockfile is one file.
import { dependenciesSchema, dependencyFacts, localLicensesDependenciesSchema } from './inspection-details-model.js';
import type { DependencyAdvisory, DependencyAsset, DependencyPackage } from './inspection-details-model.js';

import { byId, byName, dependencyIndexSchema, dependencyPartSchema, flags, licenseSources } from './dependency-table-format.js';
import { choice, decodeTargets, invalid, known, number, required, TableReader } from './dependency-table-reader.js';
import { decodePart } from './decode-dependency-part.js';
import type { Part } from './decode-dependency-part.js';

export { dependencyIndexSchema, dependencyPartSchema } from './dependency-table-format.js';

type Input = DependencyAsset['inputs'][number];
type Graph = NonNullable<Input['lockfile']>;
/** An inventory as files: the index the inspection names, and its parts by name. */
export interface DependencyFiles {
  readonly index: string;
  readonly parts: ReadonlyMap<string, string>;
}

/** A package ends its part where its name hashes to zero modulo this: parts hold this many packages on average. */
const partLength = 64;
const partName = /^[a-f0-9]{64}$/;
const formats = ['cyclonedx', 'spdx'] as const;
const advisoryLevels = ['critical', 'high', 'medium', 'low', 'unknown'] as const;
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

function compare(left: string, right: string): number {
  return Number(left > right) - Number(left < right);
}

function compareOptional(left: string | undefined, right: string | undefined): number {
  return compare(left ?? '', right ?? '');
}

function table(values: readonly (string | undefined)[]) {
  const entries = [...new Set(values.filter((value): value is string => value !== undefined))].sort(compare);
  const indexes = new Map<string | undefined, number>(entries.map((value, index) => [value, index]));
  return { entries, index: (value: string | undefined) => indexes.get(value) };
}

function packageFlags(item: DependencyPackage): number | undefined {
  return packageBits.reduce((bits, [flag, test]) => test(item) ? bits | flag : bits, 0) || undefined;
}

/** The order the decoded inventory lists packages in. */
function byPackage(left: DependencyPackage, right: DependencyPackage): number {
  return compare(left.name, right.name) || compareOptional(left.version, right.version) || left.line - right.line
    || compareOptional(left.id, right.id);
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

/** The edges of one lockfile: each target resolved by name or by id, each node's targets in their recorded order. */
function resolveEdges(sourcesOf: readonly (readonly [from: string, targets: readonly string[]])[], roots: readonly string[],
  packages: readonly DependencyPackage[]): Graph['edges'] {
  const names = new Map<string, string | null>();
  const ids = new Set(roots);
  for (const { id, name } of packages) {
    if (id === undefined) continue;
    ids.add(id);
    names.set(name, names.has(name) ? null : id);
  }
  const resolve = (target: string): string => {
    const id = target.startsWith(byName) ? names.get(target.slice(1)) : target.slice(1);
    return typeof id === 'string' && ids.has(id) ? id : invalid('edge target');
  };
  return sourcesOf.flatMap(([from, targets]) => targets.map(target => ({ from, to: resolve(target) })));
}

function validLinks(advisories: readonly number[], advisoryCount: number): boolean {
  return advisories.length > 0 && advisories.every(value => value < advisoryCount) && new Set(advisories).size === advisories.length;
}

function validScore(score: string | undefined): boolean {
  return !score || (/^(?:10|\d)\.\d$/.test(score) && Number(score) <= 10);
}

function decodeAdvisory(reader: TableReader): DependencyAdvisory {
  const [id, alias, level, score, summary, url, ...fixed] = reader.line();
  // A row too short to hold an alias and a score has no url either.
  if (!id || !level || !summary || !url?.startsWith('https://')) invalid('advisory row');
  if (!validScore(score) || fixed.some(version => !version)) invalid('advisory row');
  return { id, ...known({ alias: alias || undefined }), level: choice(level, advisoryLevels, 'advisory level'),
    ...known({ cvss: score ? Number(score) : undefined }), summary, url, fixed };
}

/** A lockfile as the index lists it, before its parts are read. */
interface IndexInput extends Omit<Input, 'packages' | 'lockfile'> {
  readonly graph?: { readonly format: string; readonly ecosystem: string; readonly roots: readonly string[]; readonly losses: readonly string[];
    readonly edges: readonly (readonly [from: string, targets: readonly string[]])[] };
  readonly parts: readonly (readonly [name: string, line: number])[];
  readonly advisoryLinks: readonly (readonly [position: number, advisories: readonly number[]])[];
}

interface Index {
  readonly schema: DependencyAsset['schema'];
  readonly advisories?: readonly DependencyAdvisory[];
  readonly inputs: readonly IndexInput[];
}

function readGraph(reader: TableReader, losses: readonly string[]): IndexInput['graph'] {
  const graph = reader.rows('graph', () => reader.line(2));
  if (graph.length > 1 || (!graph.length && losses.length)) invalid('graph');
  const [fields] = graph;
  if (fields === undefined) return undefined;
  const roots = reader.rows('roots', () => required(reader.line(1)[0]!, 'root'));
  const edges = reader.rows('root-edges', () => {
    const [position, ...targets] = reader.line();
    const from = roots[number(position ?? '', 'edge source')];
    return [from ?? invalid('edge source'), decodeTargets(targets, 'edge target')] as const;
  });
  if (new Set(edges.map(([from]) => from)).size !== edges.length) invalid('edge source');
  return { format: required(fields[0]!, 'graph format'), ecosystem: required(fields[1]!, 'graph ecosystem'), roots, losses, edges };
}

function readInput(reader: TableReader, advisoryCount: number): IndexInput {
  if (reader.count('input') !== 1) invalid('input count');
  const [path, ecosystem, kind, unverified, osi, other, unknown] = reader.line(7);
  if (unverified !== '' && unverified !== '1') invalid('input verification');
  const format = kind === '' ? undefined : choice(kind!, formats, 'import format');
  const facts = reader.rows('facts', () => choice(reader.line(1)[0]!, dependencyFacts, 'recorded fact'));
  if (new Set(facts).size !== facts.length) invalid('recorded facts');
  const losses = reader.rows('losses', () => required(reader.line(1)[0]!, 'loss'));
  const groups = reader.rows('group-counts', () => {
    const [name, count] = reader.line(2);
    return { name: required(name!, 'group'), count: number(count!, 'group count') };
  });
  const graph = readGraph(reader, losses);
  const parts = reader.rows('parts', () => {
    const [name, line] = reader.line(2);
    return [partName.test(name!) ? name! : invalid('part name'), number(line!, 'part line')] as const;
  });
  const seen = new Set<number>();
  const advisoryLinks = reader.rows('advisory-links', () => {
    const [position, ...refs] = reader.line();
    const index = number(position ?? '', 'advisory package position');
    const advisories = refs.map(value => number(value, 'advisory position'));
    if (seen.has(index) || !validLinks(advisories, advisoryCount)) invalid('advisory links');
    seen.add(index);
    return [index, advisories] as const;
  });
  const licenseKinds = { osi: number(osi!, 'license count'), other: number(other!, 'license count'), unknown: number(unknown!, 'license count') };
  return { path: required(path!, 'input path'), ecosystem: required(ecosystem!, 'ecosystem'),
    ...known({ format, unverified: unverified ? true as const : undefined }),
    groups, licenseKinds, facts, ...known({ graph }), parts, advisoryLinks };
}

function readIndex(text: string): Index {
  const reader = new TableReader(text, dependencyIndexSchema);
  const [schema] = reader.line(1);
  if (schema !== dependenciesSchema && schema !== localLicensesDependenciesSchema) invalid('schema');
  const advisories = reader.has('advisories') ? reader.rows('advisories', () => decodeAdvisory(reader)) : undefined;
  const inputs = reader.rows('inputs', () => readInput(reader, advisories?.length ?? 0));
  reader.end();
  return { schema, inputs, ...known({ advisories }) };
}

/** The packages of the parts the index lists, in its order, at the lines it places them, with their edges. */
function placeParts(names: IndexInput['parts'], part: (name: string) => Part) {
  const packages: DependencyPackage[] = [];
  const edges: (readonly [from: string, targets: readonly string[]])[] = [];
  for (const [name, start] of names) {
    const { packages: rows, edges: links } = part(name);
    const offset = packages.length;
    placePackages(rows, start, packages);
    for (const [index, targets] of links) edges.push([packages[offset + index]!.id!, targets]);
  }
  return { packages, edges };
}

function placePackages(rows: Part['packages'], start: number, packages: DependencyPackage[]): void {
  let end = start - 1;
  for (const { item, gap, length } of rows) {
    const line = end + 1 + gap;
    end = line + length - 1;
    if (line < 1 || !Number.isSafeInteger(end)) invalid('line range');
    packages.push({ ...item, line, endLine: end });
  }
}

function decodeInput({ graph, parts, advisoryLinks, ...input }: IndexInput, part: (name: string) => Part): Input {
  const { packages, edges } = placeParts(parts, part);
  const { osi, other, unknown } = input.licenseKinds;
  if (osi + other + unknown !== packages.length || input.groups.some(({ count }) => count > packages.length)) invalid('input counts');
  if (graph === undefined && edges.length) invalid('graph');
  for (const [index, advisories] of advisoryLinks) {
    const item = packages[index];
    if (item === undefined) invalid('advisory links');
    packages[index] = { ...item, advisories };
  }
  const lockfile = graph && { format: graph.format, ecosystem: graph.ecosystem, roots: graph.roots,
    edges: resolveEdges([...graph.edges, ...edges], graph.roots, packages), losses: graph.losses };
  return { ...input, packages: packages.sort(byPackage), ...known({ lockfile }) };
}

/** The parts an index lists, each once, in the order it lists them: what a reader fetches before it decodes. */
export function dependencyParts(index: string): string[] {
  return [...new Set(readIndex(index).inputs.flatMap(({ parts }) => parts.map(([name]) => name)))];
}

/** Decodes an index and its parts, by name, into the same package and graph model used by the viewer. */
export function decodeDependencyAsset(index: string, parts: ReadonlyMap<string, string>): DependencyAsset {
  const { schema, advisories, inputs } = readIndex(index);
  const decoded = new Map<string, Part>();
  const part = (name: string): Part => {
    let value = decoded.get(name);
    if (value === undefined) {
      value = decodePart(parts.get(name) ?? invalid('part ' + name), schema);
      decoded.set(name, value);
    }
    return value;
  };
  return { schema, inputs: inputs.map(input => decodeInput(input, part)), ...known({ advisories }) };
}
