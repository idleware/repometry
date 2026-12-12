import { dependenciesSchema } from './inspection-details-model.js';
import type { DependencyAsset, DependencyPackage } from './inspection-details-model.js';
import { dependencyPartSchema, flags, licenseSources } from './dependency-table-format.js';
import { choice, decodeTargets, invalid, known, number, required, TableReader } from './dependency-table-reader.js';

type PackageRow = { item: DependencyPackage; deprecated: boolean };
type Extra = { id?: string; deprecated?: string };
interface PackageTables {
  readonly sources: readonly NonNullable<DependencyPackage['source']>[];
  readonly groups: readonly (readonly string[])[];
  readonly licenses: readonly { license: string; kind: DependencyPackage['licenseKind'] }[];
}

const sources = ['registry', 'git', 'url', 'file', 'workspace'] as const;
const licenseKinds = ['osi', 'other', 'unknown'] as const;

const provenanceMask = flags.goModuleLicense | flags.packageDeclaration | flags.packageFingerprint | flags.registryLicense;
const allFlags = Object.values(flags).reduce((bits, flag) => bits | flag, 0);

/** Masked flag values no package records: `direct` without its record, or both sides of one state. */
const conflicts = [
  [flags.direct | flags.directRecorded, flags.direct],
  [flags.hasIntegrity | flags.noIntegrity, flags.hasIntegrity | flags.noIntegrity],
  [flags.installScripts | flags.noInstallScripts, flags.installScripts | flags.noInstallScripts],
] as const;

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

function decodeFlags(state: string, version: string, schema: DependencyAsset['schema']): number {
  const bits = state === '' ? 0 : number(state, 'flags');
  const emptyVersion = (bits & flags.emptyVersion) !== 0;
  const provenance = bits & provenanceMask;
  if (bits > allFlags || conflicts.some(([mask, value]) => (bits & mask) === value)) invalid('flags');
  if (emptyVersion && version !== '') invalid('flags');
  if ((provenance & (provenance - 1)) !== 0 || schema === dependenciesSchema && provenance > flags.goModuleLicense) invalid('flags');
  return bits;
}

function packageStates(bits: number) {
  return known({
    direct: bits & flags.directRecorded ? Boolean(bits & flags.direct) : undefined,
    hasIntegrity: optionalFlag(bits, flags.hasIntegrity, flags.noIntegrity),
    installScripts: optionalFlag(bits, flags.installScripts, flags.noInstallScripts),
    overlongLicense: bits & flags.overlongLicense ? true as const : undefined,
    licenseSource: licenseSources.find(([flag]) => (bits & flag) !== 0)?.[1],
  });
}

/** A part's package before the index places it: its lines are a gap after the previous package and a length. */
interface PartPackage extends PackageRow {
  readonly gap: number;
  readonly length: number;
}

/** A part as read, before the index places it in a lockfile. */
export interface Part {
  readonly packages: readonly PartPackage[];
  readonly edges: readonly (readonly [index: number, targets: readonly string[]])[];
}

/** A package's gap is written where it differs from the previous package's; the first package's is none. */
function decodePartPackage(reader: TableReader, tables: PackageTables, schema: DependencyAsset['schema'], previousGap: number): PartPackage {
  const [name, version, sourceIndex, groupIndex, licenseIndex, state, gap, length] = reader.line(8);
  const bits = decodeFlags(state!, version!, schema);
  const source = reference(sourceIndex!, tables.sources, 'source index');
  const groups = reference(groupIndex!, tables.groups, 'group-set index') ?? [];
  const license = reference(licenseIndex!, tables.licenses, 'license index');
  const lines = number(length!, 'line count');
  if (!lines) invalid('line range');
  return { deprecated: Boolean(bits & flags.deprecated), gap: gap === '' ? previousGap : number(gap!, 'line gap', true), length: lines, item: {
    name: required(name!, 'name'), ...known({ version: version || bits & flags.emptyVersion ? version : undefined, source }),
    groups, ...known({ license: license?.license }), licenseKind: license?.kind ?? 'unknown',
    ...packageStates(bits), line: 0, endLine: 0,
  } };
}

/** Package ids and deprecation messages, keyed by package position. An id is written as the code units it shares with
 * the part's previous id and the rest. */
function decodeExtras(reader: TableReader, rows: readonly PackageRow[]): Map<number, Extra> {
  const extras = new Map<number, Extra>();
  let previous = '';
  for (const [position, shared, rest, deprecated] of reader.rows('extras', () => reader.line(4))) {
    const id = readPrefixedId(previous, shared!, rest!);
    if (id !== undefined) previous = id;
    const index = number(position!, 'package index');
    const deprecates = rows[index]?.deprecated;
    // Only a deprecated package carries a message, and an extra row without one names an id.
    if (deprecates === undefined || extras.has(index) || (!deprecates && (deprecated || id === undefined))) invalid('package extras');
    extras.set(index, known({ id, deprecated: deprecates ? deprecated : undefined }));
  }
  return extras;
}

function readPrefixedId(previous: string, shared: string, rest: string): string | undefined {
  if (shared === '' && rest === '') return undefined;
  const kept = shared === '' ? 0 : number(shared, 'shared id prefix');
  const id = previous.slice(0, kept) + rest;
  if (kept > previous.length || id === '') invalid('package extras');
  return id;
}

export function decodePart(text: string, schema: DependencyAsset['schema']): Part {
  const reader = new TableReader(text, dependencyPartSchema);
  const sourceTable = reader.rows('sources', () => choice(reader.line(1)[0]!, sources, 'source kind'));
  const groups = reader.rows('groups', () => reader.line().map(value => required(value, 'group')));
  const licenses = reader.rows('licenses', () => {
    const [license, kind] = reader.line(2);
    return { license: license!, kind: choice(kind!, licenseKinds, 'license kind') };
  });
  const tables = { sources: sourceTable, groups, licenses };
  const rows: PartPackage[] = [];
  for (let count = reader.count('packages'); rows.length < count;) rows.push(decodePartPackage(reader, tables, schema, rows.at(-1)?.gap ?? 0));
  if (!rows.length || rows[0]!.gap !== 0) invalid('part');
  const extras = decodeExtras(reader, rows);
  const packages = rows.map((entry, index) => {
    const extra = extras.get(index);
    if (entry.deprecated && extra === undefined) invalid('deprecation message');
    return extra === undefined ? entry : { ...entry, item: { ...entry.item, ...extra } };
  });
  const seen = new Set<number>();
  const edges = reader.rows('edges', () => {
    const [position, ...targets] = reader.line();
    const index = number(position ?? '', 'edge source');
    if (packages[index]?.item.id === undefined || seen.has(index)) invalid('edge source');
    seen.add(index);
    return [index, decodeTargets(targets, 'edge target')] as const;
  });
  reader.end();
  return { packages, edges };
}
