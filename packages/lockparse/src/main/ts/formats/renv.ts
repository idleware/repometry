import { isRecord, readJson } from '../json.js';
import { locateJsonSpans, pointer } from '../json-spans.js';
import { configuredMirror, registryHost } from './public-registry.js';
import type { LockEdge, LockFormat, LockGraph, LockInput, LockPackage, Loss, PackageSource } from '../model.js';

export const renv: LockFormat = { id: 'renv', ecosystem: 'cran', files: ['renv.lock'],
  edges: true, direct: false, licenses: true };

const sources = new Map<string, PackageSource>([
  ['repository', 'registry'], ['bioconductor', 'registry'],
  ['github', 'git'], ['gitlab', 'git'], ['bitbucket', 'git'], ['git', 'git'],
  ['local', 'path'], ['cellar', 'path'], ['url', 'url'],
]);

interface Names {
  readonly required: Set<string>;
  readonly optional: Set<string>;
  readonly known: boolean;
}

interface Entry {
  readonly key: string;
  readonly package: Omit<LockPackage, 'line' | 'endLine'>;
  readonly dependencies: Names;
}

const rName = /^[a-zA-Z][a-zA-Z0-9.]*$/;
const runtime = ['Depends', 'Imports', 'LinkingTo'] as const;
const supplements = ['Suggests', 'Enhances'] as const;

function fieldText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function declaredList(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value) && value.every(item => typeof item === 'string')) return value.flatMap(declaredList);
  if (typeof value !== 'string') throw new Error('Invalid renv dependency declarations');
  return value.split(',').filter(item => item.trim()).map(item => {
    const name = /^([a-zA-Z][a-zA-Z0-9.]*)(?:\s*\([^()]*\))?$/.exec(item.trim())?.[1];
    if (name === undefined) throw new Error('Invalid renv dependency name');
    return name;
  });
}

function dependencies(row: Record<string, unknown>): Names {
  const required = new Set(declaredList(row.Requirements));
  for (const field of runtime) for (const name of declaredList(row[field])) required.add(name);
  const optional = new Set(supplements.flatMap(field => declaredList(row[field])));
  // Requirements may include base R itself, which is held in the separate R version record.
  required.delete('R');
  optional.delete('R');
  const known = row.Requirements !== undefined || runtime.some(field => row[field] !== undefined);
  return { required, optional, known };
}

const cranHosts = ['cloud.r-project.org', 'cran.r-project.org', 'cran.rstudio.com'];

/** Whether the lockfile's repository named CRAN is the public CRAN network. */
function cranUrl(lock: Record<string, unknown>): string | undefined {
  const repositories = isRecord(lock.R) && Array.isArray(lock.R.Repositories) ? lock.R.Repositories : [];
  const urls = repositories.flatMap(row => isRecord(row) && row.Name === 'CRAN' ? [row.URL] : []);
  return urls.length === 1 && typeof urls[0] === 'string' ? urls[0] : undefined;
}

function readPackage(key: string, raw: unknown, cran: boolean, mirror: boolean): Entry {
  if (!isRecord(raw)) throw new Error('Invalid renv package record');
  const name = fieldText(raw.Package) ?? key;
  const version = fieldText(raw.Version);
  if (!rName.test(name) || !version || name !== key) throw new Error('Incomplete renv package coordinate');
  const source = sources.get((fieldText(raw.Source) ?? '').toLowerCase()) ?? 'unknown';
  const license = fieldText(raw.License);
  const fromCran = source === 'registry' && raw.Source === 'Repository' && raw.Repository === 'CRAN';
  return { key, package: { id: 'pkg:cran/' + encodeURIComponent(name) + '@' + encodeURIComponent(version), name, version,
    source, groups: [], direct: 'unknown', ...(license === undefined ? {} : { license }),
    ...(cran && fromCran ? { publicRegistry: true as const } : {}), ...(mirror && fromCran ? { mirrorRegistry: true as const } : {}) },
    dependencies: dependencies(raw) };
}

function links(entries: readonly Entry[]) {
  const index = new Map(entries.map(row => [row.key, row.package.id]));
  const edges: LockEdge[] = [];
  let incomplete = false;
  for (const { package: pkg, dependencies: { known, required, optional } } of entries) {
    if (!known) incomplete = true;
    for (const name of new Set([...required, ...optional])) {
      const target = index.get(name);
      if (target !== undefined) edges.push({ from: pkg.id, to: target });
      else if (required.has(name)) incomplete = true;
    }
  }
  return { edges, incomplete };
}

export function readRenv({ text, detectPublicRegistry = false, registryMirrors }: LockInput): LockGraph {
  const lock = readJson(text);
  if (!isRecord(lock) || !isRecord(lock.Packages)) throw new Error('Invalid renv package table');
  const url = cranUrl(lock);
  const cran = detectPublicRegistry && cranHosts.some(host => registryHost(url, host));
  const mirror = configuredMirror(url, registryMirrors?.cran);
  const entries = Object.entries(lock.Packages).map(([key, value]) => readPackage(key, value, cran, mirror));
  const paths = entries.map(({ key }) => pointer(['Packages', key]));
  const spans = locateJsonSpans(text, new Set(paths), 2);
  const packages = entries.map(({ package: pkg }, index): LockPackage => {
    const span = spans.get(paths[index]!);
    if (span === undefined) throw new Error('Missing renv package provenance');
    return { ...pkg, ...span };
  });
  const { edges, incomplete } = links(entries);
  const losses: Loss[] = ['roots', 'direct', 'groups'];
  if (incomplete) losses.push('edges');
  if (packages.some(row => row.license === undefined)) losses.push('licenses');
  return { format: 'renv', ecosystem: 'cran', packages, edges, roots: [], losses };
}
