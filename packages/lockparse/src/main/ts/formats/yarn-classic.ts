import { readLines } from './lines.js';
import { declaredKind, isWorkspace, lockFolder, manifestAt, manifestFolders } from './yarn-manifest.js';
import type { Manifest } from './yarn-manifest.js';
import { npmPurl } from './js-package.js';
import type { Qualifier } from './js-package.js';
import { splitDescriptor, sriIntegrity } from './yarn-graph.js';
import type { EdgeKind, Entry, Link, YarnDraft } from './yarn-graph.js';
import type { LockInput, PackageSource } from '../model.js';
import { configuredMirror, registryHost } from './public-registry.js';

interface Block {
  readonly descriptors: readonly string[];
  readonly fields: Map<string, string>;
  readonly lists: Map<string, Map<string, string>>;
  readonly line: number;
  endLine: number;
}

function quotedEnd(text: string, line: number): number {
  for (let index = 1; index < text.length; index++) {
    if (text[index] === '\\') index++;
    else if (text[index] === '"') return index;
  }
  throw new Error('Unterminated string on line ' + line);
}

/** Read one leading token, quoted or bare, and return it with the rest of the text. */
function token(text: string, line: number, stop: RegExp): readonly [string, string] {
  if (text.startsWith('"')) {
    const end = quotedEnd(text, line);
    const value: unknown = JSON.parse(text.slice(0, end + 1));
    if (typeof value !== 'string') throw new Error('Invalid string on line ' + line);
    return [value, text.slice(end + 1)];
  }
  const end = text.search(stop);
  const value = end < 0 ? text : text.slice(0, end);
  if (value === '') throw new Error('Expected a value on line ' + line);
  return [value, end < 0 ? '' : text.slice(end)];
}

function readKeys(text: string, line: number): string[] {
  const keys: string[] = [];
  let rest = text;
  for (;;) {
    const [key, after] = token(rest.trimStart(), line, /\s*,/);
    keys.push(key);
    rest = after.trimStart();
    if (rest === '') return keys;
    if (!rest.startsWith(',')) throw new Error('Invalid entry key on line ' + line);
    rest = rest.slice(1);
  }
}

/** Split `key value` or `key:`; the value is undefined for a nested list. */
function readField(text: string, line: number): { readonly key: string; readonly value?: string } {
  const quotedKey = text.startsWith('"');
  const [raw, rest] = token(text, line, /\s/);
  const tail = rest.trim();
  if (!quotedKey && tail === '' && raw.length > 1 && raw.endsWith(':')) return { key: raw.slice(0, -1) };
  if (quotedKey && rest === ':') return { key: raw };
  if (!/^\s/.test(rest) || tail === '') throw new Error('Expected a value on line ' + line);
  const [value, after] = token(tail, line, /$/);
  if (after.trim() !== '') throw new Error('Unexpected text on line ' + line);
  return { key: raw, value };
}

/** Parse the Yarn 1 lockfile grammar: entry keys at column 0, fields at two spaces, lists at four. */
function readBlocks(text: string): { readonly blocks: readonly Block[]; readonly header: boolean } {
  const blocks: Block[] = [];
  let header = false;
  let current: Block | undefined;
  let list: Map<string, string> | undefined;
  for (const { text: raw, offset } of readLines(text.startsWith('﻿') ? text.slice(1) : text)) {
    const line = offset + 1;
    const body = raw.trimStart();
    if (body === '') continue;
    if (body.startsWith('#')) {
      if (/^#\s*yarn lockfile v1\s*$/.test(body)) header = true;
      continue;
    }
    const indent = raw.length - body.length;
    if (raw.slice(0, indent).includes('\t') || indent % 2 !== 0 || indent > 4) throw new Error('Invalid indentation on line ' + line);
    const end = body.trimEnd();
    if (indent === 0) {
      if (!end.endsWith(':')) throw new Error('Expected an entry key on line ' + line);
      current = { descriptors: readKeys(end.slice(0, -1), line), fields: new Map(), lists: new Map(), line, endLine: line };
      blocks.push(current);
      list = undefined;
      continue;
    }
    if (current === undefined) throw new Error('Unexpected indentation on line ' + line);
    current.endLine = line;
    const { key, value } = readField(end, line);
    if (indent === 2) {
      if (current.fields.has(key) || current.lists.has(key)) throw new Error('Duplicate field on line ' + line);
      list = undefined;
      if (value !== undefined) current.fields.set(key, value);
      else current.lists.set(key, list = new Map());
    } else {
      if (list === undefined || value === undefined || list.has(key)) throw new Error('Unexpected list item on line ' + line);
      list.set(key, value);
    }
  }
  return { blocks, header };
}

const gitRange = /^(?:git\+|git:|git@|ssh:|github:|gitlab:|bitbucket:)|^[\w.-]+\/[\w.-]+(?:#.*)?$/;
const localReference = /^(?:file|link|portal):/;

interface Classified {
  readonly source: PackageSource;
  readonly qualifiers: readonly Qualifier[];
}

/** Classic records ranges and a resolved URL; together they tell the source apart. */
function classify(ranges: readonly string[], resolved: string | undefined): Classified {
  if (resolved !== undefined && localReference.test(resolved)) {
    return { source: 'path', qualifiers: [['path', resolved.slice(resolved.indexOf(':') + 1)]] };
  }
  const local = ranges.find(range => localReference.test(range));
  if (resolved === undefined && local !== undefined) return { source: 'path', qualifiers: [['path', local.slice(local.indexOf(':') + 1)]] };
  if ((resolved !== undefined && /^(?:git\+|git:|git@|ssh:)/.test(resolved)) || ranges.some(range => gitRange.test(range))) {
    return { source: 'git', qualifiers: [['vcs_url', resolved ?? ranges.find(range => gitRange.test(range))!]] };
  }
  if (ranges.some(range => /^https?:/.test(range))) {
    return { source: 'url', qualifiers: [['download_url', (resolved ?? ranges[0]!).replace(/#[0-9a-f]{40}$/i, '')]] };
  }
  if (resolved !== undefined && /^https?:/.test(resolved)) return { source: 'registry', qualifiers: [] };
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

export function readClassic(input: LockInput): YarnDraft {
  const { blocks, header } = readBlocks(input.text);
  if (!header && !blocks.length) throw new Error('Not a Yarn lockfile');
  const entries = blocks.map(block => readEntry(block, input));
  const descriptors = new Map<string, number>();
  blocks.forEach((block, index) => {
    for (const descriptor of block.descriptors) {
      if (descriptors.has(descriptor)) throw new Error('Duplicate Yarn descriptor on line ' + block.line);
      descriptors.set(descriptor, index);
    }
  });
  const roots = readRoots(input);
  const members = new Map<string, string>();
  for (const { id, manifest } of roots ?? []) if (manifest.name !== undefined) members.set(manifest.name, id);
  const links: Link[] = [];
  let unresolved = false;
  blocks.forEach(({ lists }, from) => {
    for (const [field, kind] of [['dependencies', 'prod'], ['optionalDependencies', 'optional']] as const) {
      for (const [name, range] of lists.get(field) ?? []) {
        const to = descriptors.get(name + '@' + range) ?? members.get(name);
        if (to === undefined) unresolved ||= kind !== 'optional';
        else links.push({ from, to, kind });
      }
    }
  });
  for (const { id, manifest } of roots ?? []) {
    const names = new Set([...manifest.dependencies.keys(), ...manifest.optionalDependencies.keys(), ...manifest.devDependencies.keys()]);
    for (const name of names) {
      const kind = declaredKind(manifest, name)!;
      const to = declaredRanges(manifest, name, kind).map(range => descriptors.get(name + '@' + range)).find(index => index !== undefined)
        ?? members.get(name);
      if (to === undefined) unresolved ||= kind !== 'optional';
      else links.push({ from: id, to, kind });
    }
  }
  return { entries, links, roots: roots?.map(({ id }) => id) ?? [], rootsKnown: roots !== undefined, unresolved,
    groupsKnown: roots === undefined ? 'none' : 'full' };
}
