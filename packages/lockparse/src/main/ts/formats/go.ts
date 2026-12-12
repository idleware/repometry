import { readGoMod } from './go-mod.js';
import { readLines } from './lines.js';
import type { LockFormat, LockGraph, LockInput, LockPackage, Loss } from '../model.js';

export const go: LockFormat = { id: 'go', ecosystem: 'go', files: ['go.mod'],
  edges: true, direct: true, licenses: false, integrity: true };

const canonical = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+incompatible)?$/;

function packageUrl(name: string, version?: string): string {
  return 'pkg:golang/' + name.split('/').map(encodeURIComponent).join('/')
    + (version === undefined ? '' : '@' + encodeURIComponent(version));
}

function key({ name, version }: { name: string; version?: string }): string {
  return name + '\0' + (version ?? '');
}

function readGoSum(text: string): ReadonlyMap<string, string> {
  const checksums = new Map<string, string>();
  const content = /^([A-Za-z0-9._~/-]+)[ \t]+([^ \t]+)[ \t]+(h[0-9]+:[A-Za-z0-9+/]+={0,2})$/;
  for (const { text: row, offset } of readLines(text)) {
    if (!row.trim()) continue;
    const checksum = content.exec(row.trim());
    if (checksum === null) throw new Error('Invalid go.sum entry on line ' + (offset + 1));
    const [, name, version, hash] = checksum;
    if (version!.endsWith('/go.mod')) continue;
    if (!canonical.test(version!)) throw new Error('Invalid go.sum version on line ' + (offset + 1));
    const id = key({ name: name!, version });
    const previous = checksums.get(id);
    if (previous !== undefined && previous !== hash) throw new Error('Conflicting go.sum checksums on line ' + (offset + 1));
    checksums.set(id, hash!);
  }
  return checksums;
}

type Requirement = ReturnType<typeof readGoMod>['requirements'][number];
type Replacement = ReturnType<typeof readGoMod>['replacements'][number];

/** The module a requirement resolves to after exclusions and replacements; undefined when it does not resolve. */
function resolve(row: Requirement, excludes: ReadonlySet<string>, replacements: ReadonlyMap<string, Replacement['next']>) {
  if (excludes.has(key(row))) return undefined;
  const replacement = replacements.get(key(row)) ?? replacements.get(key({ name: row.name }));
  const local = replacement !== undefined && 'path' in replacement;
  const { name, version } = replacement !== undefined && 'version' in replacement ? replacement : row;
  return canonical.test(version) ? { name, version, local } : undefined;
}

function goPackage(row: Requirement, { name, version, local }: NonNullable<ReturnType<typeof resolve>>,
  sums: ReadonlyMap<string, string>): LockPackage {
  const integrity = local ? undefined : sums.get(key({ name, version }));
  return { id: packageUrl(name, version), name, version, source: local ? 'path' : 'unknown',
    groups: row.indirect ? ['indirect'] : [], direct: !row.indirect, line: row.line, endLine: row.line,
    ...(integrity === undefined ? {} : { integrity }) };
}

export function readGo({ path, text, manifests }: LockInput): LockGraph {
  const filename = path.slice(0, path.lastIndexOf('/') + 1) + 'go.sum';
  if (!manifests || !Object.hasOwn(manifests, filename)) throw new Error('The go.mod input requires its go.sum companion');
  const manifest = readGoMod(text);
  const sums = readGoSum(manifests[filename]!);
  const excludes = new Set(manifest.excluded.map(key));
  const replacements = new Map(manifest.replacements.map(({ previous, next }) => [key(previous), next]));
  const packages = new Map<string, LockPackage>();
  const root = packageUrl(manifest.module);
  let unresolved = false;
  for (const row of manifest.requirements) {
    const module = resolve(row, excludes, replacements);
    if (module === undefined) {
      unresolved = true;
      continue;
    }
    const pkg = goPackage(row, module, sums);
    if (packages.has(pkg.id)) throw new Error('Duplicate Go module identity');
    packages.set(pkg.id, pkg);
  }
  const losses: Loss[] = [];
  if (packages.size > 0 || unresolved) losses.push('edges', 'licenses', 'resolution');
  if (manifest.tools) losses.push('groups');
  return { format: 'go', ecosystem: 'go', packages: [...packages.values()],
    edges: [...packages.keys()].map(to => ({ from: root, to })), roots: [root], losses };
}
