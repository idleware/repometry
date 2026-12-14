// An inspection's dependency inventory on the wire: one small index per inventory and content-addressed parts the
// indexes share. A part is a run of one lockfile's packages in line order, cut where a package name's hash says, so the
// cuts stay put from commit to commit and a lockfile change rewrites only the runs it touches. A part names no lockfile,
// no absolute line and no other part: the index places it, so the same run in another commit or lockfile is one file.
import { dependenciesSchema, dependencyFacts, localLicensesDependenciesSchema } from './inspection-details-model.js';
import type { DependencyAdvisory, DependencyAsset, DependencyPackage } from './inspection-details-model.js';

import { byName, byPackage, dependencyIndexSchema } from './dependency-table-format.js';
import { choice, decodeTargets, invalid, known, number, required, TableReader } from './dependency-table-reader.js';
import { decodePart } from './decode-dependency-part.js';
import type { Part } from './decode-dependency-part.js';

export { dependencyIndexSchema, dependencyPartSchema } from './dependency-table-format.js';

type Input = DependencyAsset['inputs'][number];
type Graph = NonNullable<Input['lockfile']>;

const partName = /^[a-f0-9]{64}$/;
const formats = ['cyclonedx', 'spdx'] as const;
const advisoryLevels = ['critical', 'high', 'medium', 'low', 'unknown'] as const;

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
