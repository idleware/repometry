import { readBlocks } from './yarn-classic-blocks.js';
import type { Block } from './yarn-classic-blocks.js';
import { declaredKind, isWorkspace, lockFolder, manifestAt, manifestFolders } from './yarn-manifest.js';
import type { Manifest } from './yarn-manifest.js';
import { npmPurl } from './js-package.js';
import type { Qualifier } from './js-package.js';
import { splitDescriptor, sriIntegrity } from './yarn-graph.js';
import type { EdgeKind, Entry, Link, Node, YarnDraft } from './yarn-graph.js';
import type { LockInput, PackageSource } from '../model.js';
import { configuredMirror, registryHost } from './public-registry.js';

const gitRange = /^(?:git\+|git:|git@|ssh:|github:|gitlab:|bitbucket:)|^[\w.-]+\/[\w.-]+(?:#.*)?$/;
const localReference = /^(?:file|link|portal):/;

interface Classified {
  readonly source: PackageSource;
  readonly qualifiers: readonly Qualifier[];
}

/** Classic records ranges and a resolved URL; together they tell the source apart. */
function classify(ranges: readonly string[], resolved: string | undefined): Classified {
  // An empty string matches none of the patterns below, as no resolved URL does.
  const url = resolved ?? '';
  if (localReference.test(url)) return { source: 'path', qualifiers: [['path', url.slice(url.indexOf(':') + 1)]] };
  const local = ranges.find(range => localReference.test(range));
  if (resolved === undefined && local !== undefined) return { source: 'path', qualifiers: [['path', local.slice(local.indexOf(':') + 1)]] };
  if (/^(?:git\+|git:|git@|ssh:)/.test(url) || ranges.some(range => gitRange.test(range))) {
    return { source: 'git', qualifiers: [['vcs_url', resolved ?? ranges.find(range => gitRange.test(range))!]] };
  }
  if (ranges.some(range => /^https?:/.test(range))) {
    return { source: 'url', qualifiers: [['download_url', (resolved ?? ranges[0]!).replace(/#[0-9a-f]{40}$/i, '')]] };
  }
  if (/^https?:/.test(url)) return { source: 'registry', qualifiers: [] };
  return { source: 'unknown', qualifiers: [] };
}

/** The installed package name: an `npm:` alias names its target. */
function packageName(descriptor: string, line: number): { readonly name: string; readonly range: string } {
  const parts = splitDescriptor(descriptor);
  if (parts === undefined || parts.range === '') throw new Error('Invalid entry key on line ' + line);
  const target = parts.range.startsWith('npm:') ? splitDescriptor(parts.range.slice(4)) : undefined;
  return target === undefined ? parts : { name: target.name, range: target.range };
}

function readEntry(block: Block, input: LockInput): Entry {
  const version = block.fields.get('version');
  if (version === undefined) throw new Error('Missing version for the entry on line ' + block.line);
  const parsed = block.descriptors.map(descriptor => packageName(descriptor, block.line));
  const resolved = block.fields.get('resolved');
  const { source, qualifiers } = classify(parsed.map(({ range }) => range), resolved);
  const integrity = block.fields.get('integrity');
  const sha1 = /#([0-9a-f]{40})$/i.exec(resolved ?? '');
  const recorded = integrity === undefined ? undefined : sriIntegrity(integrity);
  const fragment = sha1 !== null && (source === 'registry' || source === 'url') ? 'sha1:' + sha1[1]!.toLowerCase() : undefined;
  const digest = recorded ?? fragment;
  const location = resolved?.replace(/#.*$/, '') ?? '';
  const publicRegistry = input.detectPublicRegistry && source === 'registry'
    && (registryHost(location, 'registry.yarnpkg.com') || registryHost(location, 'registry.npmjs.org'));
  return { name: parsed[0]!.name, version, source, qualifiers, identity: location,
    fallback: ['download_url', location], line: block.line, endLine: block.endLine,
    ...(digest === undefined ? {} : { integrity: digest }), ...(publicRegistry ? { publicRegistry: true as const } : {}),
    ...(source === 'registry' && configuredMirror(location, input.registryMirrors?.npm) ? { mirrorRegistry: true as const } : {}) };
}

interface Root {
  readonly id: string;
  readonly manifest: Manifest;
}

function rootName(manifest: Manifest, folder: string, input: LockInput): string {
  if (manifest.name !== undefined) return manifest.name;
  const path = (lockFolder(input) + folder).split('/').filter(Boolean);
  return path[path.length - 1] ?? 'root';
}

function readRoots(input: LockInput): readonly Root[] | undefined {
  const manifest = manifestAt(input, '');
  if (manifest === undefined) return undefined;
  const roots: Root[] = [{ id: npmPurl(rootName(manifest, '', input), manifest.version), manifest }];
  if (!manifest.workspaces.length) return roots;
  for (const folder of manifestFolders(input)) {
    if (!isWorkspace(manifest.workspaces, folder)) continue;
    const member = manifestAt(input, folder);
    if (member !== undefined) roots.push({ id: npmPurl(rootName(member, folder, input), member.version), manifest: member });
  }
  return roots;
}

function declaredRanges(manifest: Manifest, name: string, kind: EdgeKind): string[] {
  const preferred = kind === 'optional' ? manifest.optionalDependencies : kind === 'prod' ? manifest.dependencies : manifest.devDependencies;
  return [...new Set([preferred, manifest.dependencies, manifest.optionalDependencies, manifest.devDependencies]
    .map(map => map.get(name)).filter((range): range is string => range !== undefined))];
}

interface Linking {
  readonly links: Link[];
  unresolved: boolean;
}

function link(state: Linking, from: Node, to: Node | undefined, kind: EdgeKind): void {
  if (to === undefined) state.unresolved ||= kind !== 'optional';
  else state.links.push({ from, to, kind });
}

function indexDescriptors(blocks: readonly Block[]): Map<string, number> {
  const descriptors = new Map<string, number>();
  blocks.forEach((block, index) => {
    for (const descriptor of block.descriptors) {
      if (descriptors.has(descriptor)) throw new Error('Duplicate Yarn descriptor on line ' + block.line);
      descriptors.set(descriptor, index);
    }
  });
  return descriptors;
}

function linkRoot(state: Linking, { id, manifest }: Root, descriptors: ReadonlyMap<string, number>, members: ReadonlyMap<string, string>): void {
  const names = new Set([...manifest.dependencies.keys(), ...manifest.optionalDependencies.keys(), ...manifest.devDependencies.keys()]);
  for (const name of names) {
    const kind = declaredKind(manifest, name)!;
    const to = declaredRanges(manifest, name, kind).map(range => descriptors.get(name + '@' + range)).find(index => index !== undefined)
      ?? members.get(name);
    link(state, id, to, kind);
  }
}

export function readClassic(input: LockInput): YarnDraft {
  const { blocks, header } = readBlocks(input.text);
  if (!header && !blocks.length) throw new Error('Not a Yarn lockfile');
  const entries = blocks.map(block => readEntry(block, input));
  const descriptors = indexDescriptors(blocks);
  const roots = readRoots(input);
  const members = new Map<string, string>();
  for (const { id, manifest } of roots ?? []) if (manifest.name !== undefined) members.set(manifest.name, id);
  const state: Linking = { links: [], unresolved: false };
  blocks.forEach(({ lists }, from) => {
    for (const [field, kind] of [['dependencies', 'prod'], ['optionalDependencies', 'optional']] as const) {
      for (const [name, range] of lists.get(field) ?? []) link(state, from, descriptors.get(name + '@' + range) ?? members.get(name), kind);
    }
  });
  for (const root of roots ?? []) linkRoot(state, root, descriptors, members);
  return { entries, links: state.links, roots: roots?.map(({ id }) => id) ?? [], rootsKnown: roots !== undefined,
    unresolved: state.unresolved, groupsKnown: roots === undefined ? 'none' : 'full' };
}
