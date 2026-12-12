import { configuredMirror } from './public-registry.js';
import { locateJsonSpans, pointer } from '../json-spans.js';
import { isRecord, readJson } from '../json.js';
import { composerEvidence } from './composer-evidence.js';
import type { LockEdge, LockFormat, LockGraph, LockInput, LockPackage } from '../model.js';

export { composerEvidence } from './composer-evidence.js';

export const composer: LockFormat = { id: 'composer', ecosystem: 'composer', files: ['composer.lock'],
  edges: true, direct: true, licenses: true, integrity: true };

const packageName = /^[a-z0-9][a-z0-9_.-]*\/[a-z0-9][a-z0-9_.-]*$/i;

function packageUrl(name: string, version?: string): string {
  return 'pkg:composer/' + name.toLowerCase() + (version === undefined ? '' : '@' + encodeURIComponent(version));
}

function requirements(value: unknown): string[] {
  return isRecord(value) ? Object.keys(value).filter(key => packageName.test(key)).map(key => key.toLowerCase()) : [];
}

function manifestFor({ path, manifests }: LockInput): Record<string, unknown> | undefined {
  const name = path.slice(0, path.lastIndexOf('/') + 1) + 'composer.json';
  if (!manifests || !Object.hasOwn(manifests, name)) return undefined;
  const manifest = readJson(manifests[name]!);
  if (!isRecord(manifest)) throw new Error('composer.json must declare an object');
  return manifest;
}

interface Entry {
  readonly path: string;
  readonly locked: Omit<LockPackage, 'line' | 'endLine' | 'direct'>;
  readonly requires: readonly string[];
}

function entries(section: string, value: unknown, input: LockInput): Entry[] {
  if (!Array.isArray(value)) throw new Error(`Composer lockfile must contain a ${section} array`);
  return value.map((entry: unknown, index) => {
    if (!isRecord(entry) || typeof entry.name !== 'string' || !packageName.test(entry.name)
      || typeof entry.version !== 'string' || !entry.version.trim()) {
      throw new Error(`Invalid Composer package at ${section}[${index}]`);
    }
    const { name, version } = entry;
    const evidence = composerEvidence(entry);
    // Packagist attaches its own download notification URL to the packages it serves.
    const publicRegistry = input.detectPublicRegistry && evidence.source === 'registry'
      && entry['notification-url'] === 'https://packagist.org/downloads/';
    const notification = typeof entry['notification-url'] === 'string' ? entry['notification-url'] : undefined;
    const distribution = isRecord(entry.dist) && typeof entry.dist.url === 'string' ? entry.dist.url : undefined;
    const mirror = (evidence.source === 'registry' || evidence.source === 'url')
      && (configuredMirror(notification, input.registryMirrors?.composer) || configuredMirror(distribution, input.registryMirrors?.composer));
    return { path: pointer([section, index]), requires: requirements(entry.require), locked: {
      id: packageUrl(name, version), name, version, groups: [section], ...evidence,
      ...(publicRegistry ? { publicRegistry: true as const } : {}), ...(mirror ? { mirrorRegistry: true as const } : {}),
    } };
  });
}

function indexNames(raw: readonly Entry[]): Map<string, string | null> {
  const identical = new Set<string>();
  const byName = new Map<string, string | null>();
  for (const { locked } of raw) {
    if (identical.has(locked.id)) throw new Error('Duplicate Composer package identity');
    identical.add(locked.id);
    const name = locked.name.toLowerCase();
    byName.set(name, byName.has(name) ? null : locked.id);
  }
  return byName;
}

function readEdges(raw: readonly Entry[], root: string | undefined, direct: ReadonlySet<string>, byName: ReadonlyMap<string, string | null>) {
  const edges: LockEdge[] = [];
  let missingEdges = false;
  const link = (from: string, name: string) => {
    const to = byName.get(name);
    if (to) edges.push({ from, to });
    else missingEdges = true;
  };
  for (const { locked, requires } of raw) {
    for (const dependency of requires) link(locked.id, dependency);
  }
  if (root !== undefined) {
    for (const dependency of direct) link(root, dependency);
  }
  return { edges, missingEdges };
}

export function readComposer(input: LockInput): LockGraph {
  const lock = readJson(input.text);
  if (!isRecord(lock)) throw new Error('Composer lockfile must declare an object');
  const manifest = manifestFor(input);
  const root = typeof manifest?.name === 'string' && packageName.test(manifest.name) ? packageUrl(manifest.name) : undefined;
  const direct = new Set([...requirements(manifest?.require), ...requirements(manifest?.['require-dev'])]);
  const raw = [...entries('packages', lock.packages, input), ...entries('packages-dev', lock['packages-dev'] ?? [], input)];
  const byName = indexNames(raw);
  const directUnknown = manifest === undefined || [...direct].some(name => !byName.get(name));
  const spans = locateJsonSpans(input.text, new Set(raw.map(({ path }) => path)), 2);
  const packages = raw.map(({ path, locked }): LockPackage => {
    const range = spans.get(path);
    if (range === undefined) throw new Error('Missing Composer package source span');
    return { ...locked, ...range,
      direct: direct.has(locked.name.toLowerCase()) ? true : directUnknown ? 'unknown' : false };
  });
  const { edges, missingEdges } = readEdges(raw, root, direct, byName);
  const losses: LockGraph['losses'][number][] = [];
  if (missingEdges || root === undefined) losses.push('edges');
  if (root === undefined) losses.push('roots');
  if (directUnknown) losses.push('direct');
  return { format: 'composer', ecosystem: 'composer', packages, edges, roots: root === undefined ? [] : [root], losses };
}
