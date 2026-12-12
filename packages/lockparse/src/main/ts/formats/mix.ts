import { readMixLiterals } from './mix-literals.js';
import type { Term } from './mix-literals.js';
import type { LockEdge, LockFormat, LockGraph, LockInput, LockPackage, Loss } from '../model.js';

export const mix: LockFormat = { id: 'mix', ecosystem: 'hex', files: ['mix.lock'],
  edges: true, direct: false, licenses: false, integrity: true };

interface Requirement {
  readonly alias: string;
  readonly optional: boolean;
}

interface MixPackage {
  readonly locked: LockPackage;
  readonly dependencies?: Requirement[];
  readonly legacyHash?: boolean;
}

function text(value: Term | undefined, type: 'atom' | 'string' | 'literal'): string | undefined {
  return value?.type === type ? value.value : undefined;
}

function packageUrl(name: string, version: string, repo?: string): string {
  return 'pkg:hex/' + encodeURIComponent(name) + '@' + encodeURIComponent(version)
    + (repo === undefined || repo === 'hexpm' ? '' : '?repository=' + encodeURIComponent(repo));
}

function dependencies(value: Term | undefined): Requirement[] | undefined {
  if (value?.type !== 'list') return undefined;
  return value.values.map(entry => {
    if (entry.type !== 'tuple') throw new Error('Invalid Hex dependency tuple');
    const alias = text(entry.values[0], 'atom');
    if (alias === undefined) throw new Error('Missing Hex dependency name');
    const fields = entry.values[2];
    const optional = fields?.type === 'list' && fields.values.some(field =>
      field.type === 'pair' && field.key.value === 'optional' && text(field.value, 'literal') === 'true');
    return { alias, optional };
  });
}

function hash(value: Term | undefined): string | undefined {
  const recorded = text(value, 'string');
  return recorded && /^[a-fA-F0-9]{64}$/.test(recorded) ? 'sha256:' + recorded : undefined;
}

type Row = ReturnType<typeof readMixLiterals>[number];
type Common = Pick<LockPackage, 'groups' | 'direct' | 'line' | 'endLine'>;

function hexPackage({ key, value: { values } }: Row, common: Common, recordLocalPackageEvidence: boolean,
  detectPublicRegistry: boolean): MixPackage {
  const name = text(values[1], 'atom');
  const version = text(values[2], 'string');
  if (!name || !version) throw new Error('Invalid Hex package coordinate');
  const integrity = hash(values[7]);
  const repo = text(values[6], 'string');
  return { locked: { ...common, id: packageUrl(name, version, repo), name, version, source: 'registry',
    ...(detectPublicRegistry && repo === 'hexpm' ? { publicRegistry: true as const } : {}),
    ...(recordLocalPackageEvidence && key !== name ? { installName: key } : {}),
    ...(integrity === undefined ? {} : { integrity }) }, dependencies: dependencies(values[5]),
    legacyHash: integrity === undefined && hash(values[3]) !== undefined };
}

function readPackage(entry: Row, recordLocalPackageEvidence: boolean, detectPublicRegistry: boolean): MixPackage {
  const { key, line, endLine, value: { values } } = entry;
  const source = text(values[0], 'atom');
  const common = { groups: [], direct: 'unknown' as const, line, endLine };
  if (source === 'hex') return hexPackage(entry, common, recordLocalPackageEvidence, detectPublicRegistry);
  if (source === 'git') {
    const revision = text(values[2], 'string');
    if (!text(values[1], 'string') || !revision) throw new Error('Incomplete Git lock entry');
    return { locked: { ...common, id: packageUrl(key, revision), name: key, source: 'git' } };
  }
  throw new Error('Unsupported Mix dependency source');
}

function readEdges(parsed: ReadonlyMap<string, MixPackage>): { edges: LockEdge[]; incomplete: boolean } {
  const edges: LockEdge[] = [];
  const seen = new Set<string>();
  let incomplete = false;
  for (const { locked, dependencies } of parsed.values()) {
    if (dependencies === undefined) incomplete = true;
    for (const { alias, optional } of dependencies ?? []) {
      const target = parsed.get(alias);
      if (target === undefined) {
        if (!optional) incomplete = true;
        continue;
      }
      const key = JSON.stringify([locked.id, target.locked.id]);
      if (!seen.has(key)) edges.push({ from: locked.id, to: target.locked.id });
      seen.add(key);
    }
  }
  return { edges, incomplete };
}

export function readMix({ text, recordLocalPackageEvidence = false, detectPublicRegistry = false }: LockInput): LockGraph {
  const parsed = new Map<string, MixPackage>();
  for (const row of readMixLiterals(text)) {
    if (parsed.has(row.key)) throw new Error('Duplicate Mix dependency alias');
    parsed.set(row.key, readPackage(row, recordLocalPackageEvidence, detectPublicRegistry));
  }
  const unique = new Map<string, LockPackage>();
  for (const { locked } of parsed.values()) if (!unique.has(locked.id)) unique.set(locked.id, locked);
  const { edges, incomplete } = readEdges(parsed);
  const losses: Loss[] = [];
  if (incomplete) losses.push('edges');
  losses.push('roots', 'direct', 'groups', 'licenses');
  if ([...parsed.values()].some(pkg => pkg.legacyHash)) losses.push('integrity');
  return { format: 'mix', ecosystem: 'hex', packages: [...unique.values()], edges, roots: [], losses };
}
