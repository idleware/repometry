import { declaredKind, manifestAt, relativeFolder } from './yarn-manifest.js';
import type { Manifest } from './yarn-manifest.js';
import { overrideTarget } from './yarn-semver.js';
import { readEntries } from './yarn-berry-entry.js';
import type { BerryEntry } from './yarn-berry-entry.js';
import { Resolver } from './yarn-berry-resolver.js';
import type { Override } from './yarn-berry-resolver.js';
import type { EdgeKind, Link, YarnDraft } from './yarn-graph.js';
import type { LockInput } from '../model.js';

function workspaceKind(declared: EdgeKind | undefined, optional: boolean): EdgeKind | undefined {
  if (declared === undefined) return undefined;
  return optional && declared === 'prod' ? 'optional' : declared;
}

interface Linking {
  readonly links: Link[];
  readonly roots: number[];
  unresolved: boolean;
  manifests: number;
  unclassified: boolean;
}

/** The manifest of a workspace entry, counted as a root; undefined for other entries. */
function workspaceManifest(state: Linking, input: LockInput, entry: BerryEntry, from: number): Manifest | undefined {
  if (entry.workspace === undefined) return undefined;
  const folder = relativeFolder(entry.workspace);
  const manifest = folder === undefined ? undefined : manifestAt(input, folder);
  state.roots.push(from);
  if (manifest === undefined) state.unclassified = true;
  else state.manifests++;
  return manifest;
}

function dependencyKind(state: Linking, manifest: Manifest | undefined, name: string, optional: boolean): EdgeKind {
  const kind = optional ? 'optional' : 'prod';
  if (manifest === undefined) return kind;
  const declared = workspaceKind(declaredKind(manifest, name), optional);
  if (declared === undefined) state.unclassified = true;
  return declared ?? kind;
}

function linkEntry(state: Linking, input: LockInput, resolver: Resolver, entry: BerryEntry, from: number): void {
  const manifest = workspaceManifest(state, input, entry, from);
  const base = entry.base === undefined ? undefined : resolver.locate(entry.base);
  if (base !== undefined) state.links.push({ from, to: base, kind: 'prod' });
  else if (entry.base !== undefined) state.unresolved = true;
  for (const { name, range, optional } of entry.dependencies) {
    const to = resolver.resolve(name, range, entry.resolution);
    if (to !== undefined) state.links.push({ from, to, kind: dependencyKind(state, manifest, name, optional) });
    else state.unresolved ||= !optional;
  }
}

export function readBerry(input: LockInput): YarnDraft {
  const entries = readEntries(input);
  const overrides: Override[] = [];
  for (const [key, value] of manifestAt(input, '')?.resolutions ?? []) {
    const target = overrideTarget(key);
    if (target !== undefined) overrides.push({ ...target, value });
  }
  const resolver = new Resolver(entries, overrides);
  const state: Linking = { links: [], roots: [], unresolved: false, manifests: 0, unclassified: false };
  entries.forEach((entry, from) => linkEntry(state, input, resolver, entry, from));
  const { links, roots, unresolved, manifests, unclassified } = state;
  return { entries, links, roots, rootsKnown: roots.length > 0, unresolved,
    groupsKnown: manifests === 0 ? 'none' : unclassified ? 'partial' : 'full' };
}
