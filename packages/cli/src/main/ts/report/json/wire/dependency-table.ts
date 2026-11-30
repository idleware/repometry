import { dependenciesSchema, dependencyFacts } from './inspection-details-model.js';
import type { DependencyAdvisory, DependencyAsset, DependencyPackage } from './inspection-details-model.js';

type Input = DependencyAsset['inputs'][number];
type Graph = NonNullable<Input['lockfile']>;

const sources = ['registry', 'git', 'url', 'file', 'workspace'] as const;
const licenseKinds = ['osi', 'other', 'unknown'] as const;
const formats = ['cyclonedx', 'spdx'] as const;
const advisoryLevels = ['critical', 'high', 'medium', 'low', 'unknown'] as const;
const escapes: Readonly<Record<string, string>> = { '\\': '\\', t: '\t', n: '\n', r: '\r' };
const quoted: Readonly<Record<string, string>> = { '\\': '\\\\', '\t': '\\t', '\n': '\\n', '\r': '\\r' };
const flags = {
  directRecorded: 1, direct: 2, hasIntegrity: 4, installScripts: 8, deprecated: 16,
  noIntegrity: 32, noInstallScripts: 64, overlongLicense: 128, emptyVersion: 256,
  goModuleLicense: 512,
} as const;
const allFlags = Object.values(flags).reduce((bits, flag) => bits | flag, 0);

function row(...fields: readonly (string | number | undefined)[]): string {
  return fields.map(value => String(value ?? '').replace(/[\\\t\n\r]/g, key => quoted[key]!)).join('\t');
}

function section(name: string, rows: readonly string[]): string[] {
  return [row(name, rows.length), ...rows];
}

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function table(values: readonly (string | undefined)[]) {
  const entries = [...new Set(values.filter((value): value is string => value !== undefined))].sort(compare);
  const indexes = new Map(entries.map((value, index) => [value, index]));
  return { entries, index: (value: string | undefined) => value === undefined ? undefined : indexes.get(value) };
}

function packageFlags(item: DependencyPackage): number | undefined {
  const bits = (item.direct === undefined ? 0 : flags.directRecorded | (item.direct ? flags.direct : 0))
    | (item.hasIntegrity === undefined ? 0 : item.hasIntegrity ? flags.hasIntegrity : flags.noIntegrity)
    | (item.installScripts === undefined ? 0 : item.installScripts ? flags.installScripts : flags.noInstallScripts)
    | (item.deprecated === undefined ? 0 : flags.deprecated)
    | (item.overlongLicense ? flags.overlongLicense : 0)
    | (item.version === '' ? flags.emptyVersion : 0)
    | (item.licenseSource === 'go-module-cache' ? flags.goModuleLicense : 0);
  return bits || undefined;
}

function encodeGraph(graph: Graph | undefined, packages: readonly DependencyPackage[]): string[] {
  if (graph === undefined) return section('graph', []);
  const nodes = new Map(graph.roots.map((id, index) => [id, -index - 1]));
  packages.forEach(({ id }, index) => { if (id !== undefined) nodes.set(id, index); });
  return [
    ...section('graph', [row(graph.format, graph.ecosystem)]),
    ...section('roots', graph.roots.map(id => row(id))),
    ...section('edges', graph.edges.map(({ from, to }) => row(nodes.get(from), nodes.get(to)))),
  ];
}

function encodeInput(input: Input): string[] {
  const packages = [...input.packages].sort((left, right) => compare(left.name, right.name)
    || compare(left.version ?? '', right.version ?? '') || left.line - right.line || compare(left.id ?? '', right.id ?? ''));
  const kinds = table(packages.map(item => item.source === undefined ? undefined : row(item.source)));
  const groups = table(packages.map(item => item.groups.length ? row(...item.groups) : undefined));
  const licenses = table(packages.map(item => item.license === undefined ? undefined : row(item.license, item.licenseKind)));
  const { osi, other, unknown } = input.licenseKinds;
  const advisoryLinks = packages.flatMap(({ advisories }, index) => advisories?.length ? [row(index, ...advisories)] : []);
  return [
    ...section('input', [row(input.path, input.ecosystem, input.format, input.unverified ? 1 : undefined, osi, other, unknown)]),
    ...section('facts', input.facts.map(fact => row(fact))),
    ...section('sources', kinds.entries),
    ...section('groups', groups.entries),
    ...section('licenses', licenses.entries),
    ...section('losses', table(input.lockfile?.losses.map(loss => row(loss)) ?? []).entries),
    ...section('group-counts', input.groups.map(({ name, count }) => row(name, count))),
    ...section('packages', packages.map(item => row(item.name, item.version,
      kinds.index(item.source === undefined ? undefined : row(item.source)), groups.index(item.groups.length ? row(...item.groups) : undefined),
      licenses.index(item.license === undefined ? undefined : row(item.license, item.licenseKind)), packageFlags(item), item.line, item.endLine - item.line + 1))),
    ...section('extras', packages.flatMap(({ id, deprecated }, index) => id !== undefined || deprecated !== undefined ? [row(index, id, deprecated)] : [])),
    ...encodeGraph(input.lockfile, packages),
    ...(advisoryLinks.length ? section('advisory-links', advisoryLinks) : []),
  ];
}

/** Canonical UTF-8 text. Commit identity lives in the inspection that points to these bytes. */
export function encodeDependencyAsset(asset: DependencyAsset): string {
  const advisories = asset.advisories === undefined ? [] : section('advisories', asset.advisories.map(item =>
    row(item.id, item.alias, item.level, item.cvss === undefined ? '' : item.cvss.toFixed(1), item.summary, item.url, ...item.fixed)));
  return [dependenciesSchema, ...advisories, row('inputs', asset.inputs.length), ...asset.inputs.flatMap(encodeInput), ''].join('\n');
}

function invalid(field: string): never {
  throw new Error('Invalid dependency asset ' + field);
}

function number(value: string, field: string, signed = false): number {
  const pattern = signed ? /^-?[1-9]\d*$|^0$/ : /^(0|[1-9]\d*)$/;
  const parsed = Number(value);
  if (!pattern.test(value) || !Number.isSafeInteger(parsed)) invalid(field);
  return parsed;
}

function required(value: string, field: string): string {
  if (value === '') invalid(field);
  return value;
}

function choice<T extends string>(value: string, options: readonly T[], field: string): T {
  const result = options.find(item => item === value);
  if (result === undefined) invalid(field);
  return result;
}

/** Counts bound allocation before rows are decoded. An ordinary value cannot terminate a section. */
class TableReader {
  private position = 1;
  private readonly lines: readonly string[];

  constructor(text: string) {
    if (!text.endsWith('\n') || text.includes('\r')) invalid('line endings');
    this.lines = text.slice(0, -1).split('\n');
    if (this.lines[0] !== dependenciesSchema) invalid('schema');
  }

  count(name: string): number {
    const [label, value] = this.line(2);
    if (label !== name) invalid('section ' + name);
    const count = number(value!, name);
    if (count > this.lines.length - this.position) invalid('count for ' + name);
    return count;
  }

  line(fields?: number): string[] {
    const raw = this.lines[this.position++];
    if (raw === undefined) invalid('row');
    const parts = raw.split('\t');
    if (fields !== undefined && parts.length !== fields) invalid('row width');
    return parts.map(part => part.replace(/\\(.)|\\$/g, (_, code: string | undefined) => {
      if (code === undefined || !Object.hasOwn(escapes, code)) invalid('escape');
      return escapes[code]!;
    }));
  }

  rows<T>(name: string, read: () => T): T[] {
    return Array.from({ length: this.count(name) }, read);
  }

  has(name: string): boolean {
    return this.lines[this.position]?.startsWith(name + '\t') === true;
  }

  end(): void {
    if (this.position !== this.lines.length) invalid('trailing content');
  }
}

function reference<T>(index: string, table: readonly T[], field: string): T | undefined {
  if (index === '') return undefined;
  const value = table[number(index, field)];
  if (value === undefined) invalid(field);
  return value;
}

function optionalFlag(bits: number, yes: number, no: number): boolean | undefined {
  if ((bits & yes) !== 0) return true;
  return (bits & no) !== 0 ? false : undefined;
}

function decodePackage(reader: TableReader, tables: {
  readonly sources: readonly NonNullable<DependencyPackage['source']>[];
  readonly groups: readonly (readonly string[])[];
  readonly licenses: readonly { license: string; kind: DependencyPackage['licenseKind'] }[];
}): { item: DependencyPackage; deprecated: boolean } {
  const [name, version, sourceIndex, groupIndex, licenseIndex, state, start, length] = reader.line(8);
  const bits = state === '' ? 0 : number(state!, 'flags');
  if (bits > allFlags || (bits & flags.direct) && !(bits & flags.directRecorded)
    || (bits & flags.hasIntegrity) && (bits & flags.noIntegrity) || (bits & flags.installScripts) && (bits & flags.noInstallScripts)
    || (bits & flags.emptyVersion) && version !== '') invalid('flags');
  const line = number(start!, 'line');
  const count = number(length!, 'line count');
  const endLine = line + count - 1;
  if (!line || !count || !Number.isSafeInteger(endLine)) invalid('line range');
  const source = reference(sourceIndex!, tables.sources, 'source index');
  const groups = reference(groupIndex!, tables.groups, 'group-set index') ?? [];
  const license = reference(licenseIndex!, tables.licenses, 'license index');
  const direct = bits & flags.directRecorded ? Boolean(bits & flags.direct) : undefined;
  const hasIntegrity = optionalFlag(bits, flags.hasIntegrity, flags.noIntegrity);
  const installScripts = optionalFlag(bits, flags.installScripts, flags.noInstallScripts);
  return { deprecated: Boolean(bits & flags.deprecated), item: {
    name: required(name!, 'name'), ...(version || (bits & flags.emptyVersion) ? { version } : {}),
    ...(source === undefined ? {} : { source }), groups,
    ...(license === undefined ? {} : { license: license.license }), licenseKind: license?.kind ?? 'unknown',
    ...(direct === undefined ? {} : { direct }), ...(hasIntegrity === undefined ? {} : { hasIntegrity }),
    ...(installScripts === undefined ? {} : { installScripts }), ...(bits & flags.overlongLicense ? { overlongLicense: true } : {}),
    ...(bits & flags.goModuleLicense ? { licenseSource: 'go-module-cache' as const } : {}),
    line, endLine,
  } };
}

function decodeGraph(reader: TableReader, packages: readonly DependencyPackage[], losses: readonly string[]): Graph | undefined {
  const count = reader.count('graph');
  if (count === 0 && losses.length === 0) return undefined;
  if (count !== 1) invalid('graph');
  const [format, ecosystem] = reader.line(2);
  const roots = reader.rows('roots', () => required(reader.line(1)[0]!, 'root'));
  const node = (value: string): string => {
    const index = number(value, 'edge endpoint', true);
    const id = index < 0 ? roots[-index - 1] : packages[index]?.id;
    return id ?? invalid('edge endpoint');
  };
  const edges = reader.rows('edges', () => {
    const [from, to] = reader.line(2);
    return { from: node(from!), to: node(to!) };
  });
  return { format: required(format!, 'graph format'), ecosystem: required(ecosystem!, 'graph ecosystem'), roots, edges, losses };
}

function decodeInput(reader: TableReader, advisoryCount: number): Input {
  if (reader.count('input') !== 1) invalid('input count');
  const [path, ecosystem, kind, unverified, osi, other, unknown] = reader.line(7);
  if (unverified !== '' && unverified !== '1') invalid('input verification');
  const format = kind === '' ? undefined : choice(kind!, formats, 'import format');
  const facts = reader.rows('facts', () => choice(reader.line(1)[0]!, dependencyFacts, 'recorded fact'));
  if (new Set(facts).size !== facts.length) invalid('recorded facts');
  const sourceTable = reader.rows('sources', () => choice(reader.line(1)[0]!, sources, 'source kind'));
  const groups = reader.rows('groups', () => reader.line().map(value => required(value, 'group')));
  const licenses = reader.rows('licenses', () => {
    const [license, kind] = reader.line(2);
    return { license: license!, kind: choice(kind!, licenseKinds, 'license kind') };
  });
  const losses = reader.rows('losses', () => required(reader.line(1)[0]!, 'loss'));
  const groupCounts = reader.rows('group-counts', () => {
    const [name, count] = reader.line(2);
    return { name: required(name!, 'group'), count: number(count!, 'group count') };
  });
  const rows = reader.rows('packages', () => decodePackage(reader, { sources: sourceTable, groups, licenses }));
  const extras = new Map<number, { id?: string; deprecated?: string }>();
  for (const [position, id, deprecated] of reader.rows('extras', () => reader.line(3))) {
    const index = number(position!, 'package index');
    const entry = rows[index];
    if (!entry || extras.has(index) || (deprecated && !entry.deprecated) || (!id && !entry.deprecated)) invalid('package extras');
    extras.set(index, { ...(id ? { id } : {}), ...(entry.deprecated ? { deprecated } : {}) });
  }
  const packages = rows.map(({ item, deprecated }, index) => {
    const extra = extras.get(index);
    if (deprecated && extra === undefined) invalid('deprecation message');
    return extra === undefined ? item : { ...item, ...extra };
  });
  const counts = { osi: number(osi!, 'license count'), other: number(other!, 'license count'), unknown: number(unknown!, 'license count') };
  if (counts.osi + counts.other + counts.unknown !== packages.length || groupCounts.some(({ count }) => count > packages.length)) invalid('input counts');
  const lockfile = decodeGraph(reader, packages, losses);
  if (reader.has('advisory-links')) {
    const seen = new Set<number>();
    for (const [position, ...refs] of reader.rows('advisory-links', () => reader.line())) {
      const index = number(position ?? '', 'advisory package position');
      const item = packages[index];
      const advisories = refs.map(value => number(value, 'advisory position'));
      if (!item || seen.has(index) || !advisories.length || advisories.some(value => value >= advisoryCount)
        || new Set(advisories).size !== advisories.length) invalid('advisory links');
      seen.add(index);
      packages[index] = { ...item, advisories };
    }
  }
  return { path: required(path!, 'input path'), ecosystem: required(ecosystem!, 'ecosystem'),
    ...(format === undefined ? {} : { format }), ...(unverified ? { unverified: true } : {}),
    packages, groups: groupCounts, licenseKinds: counts, facts, ...(lockfile === undefined ? {} : { lockfile }) };
}

/** Decodes the public table into the same package and graph model used by the viewer. */
export function decodeDependencyAsset(text: string): DependencyAsset {
  const reader = new TableReader(text);
  const advisories: DependencyAdvisory[] | undefined = reader.has('advisories') ? reader.rows('advisories', () => {
    const [id, alias, level, score, summary, url, ...fixed] = reader.line();
    if (!id || alias === undefined || !level || score === undefined || (score && !/^(?:10|\d)\.\d$/.test(score) || Number(score) > 10)
      || !summary || !url?.startsWith('https://') || fixed.some(version => !version)) {
      invalid('advisory row');
    }
    return { id, ...(alias ? { alias } : {}), level: choice(level, advisoryLevels, 'advisory level'),
      ...(score ? { cvss: Number(score) } : {}), summary, url, fixed };
  }) : undefined;
  const inputs = reader.rows('inputs', () => decodeInput(reader, advisories?.length ?? 0));
  reader.end();
  return { schema: dependenciesSchema, inputs, ...(advisories === undefined ? {} : { advisories }) };
}
