import { isRecord } from '@repometry/core/internal/inspection-plugin.js';
import { entries, text } from './sbom-model.js';
import type { Positioned } from './sbom-model.js';

const inverse = new Set(['DEV_DEPENDENCY_OF', 'TEST_DEPENDENCY_OF', 'DEPENDENCY_OF', 'RUNTIME_DEPENDENCY_OF',
  'OPTIONAL_DEPENDENCY_OF', 'PROVIDED_DEPENDENCY_OF', 'BUILD_DEPENDENCY_OF']);

export function spdx(value: Record<string, unknown>): Positioned[] {
  if (value.spdxVersion !== 'SPDX-2.3') throw new Error('Expected SPDX 2.3 JSON');
  const roots = new Set(entries(value.documentDescribes, 'SPDX documentDescribes').filter(item => typeof item === 'string'));
  const document = text(value.SPDXID) ?? 'SPDXRef-DOCUMENT';
  const groups = readRelationships(entries(value.relationships, 'SPDX relationships'), document, roots);
  return entries(value.packages, 'SPDX packages').flatMap((entry, index) => {
    const dependency = readPackage(entry, index, roots, groups);
    return dependency === undefined ? [] : [dependency];
  });
}

function readRelationships(relationships: readonly unknown[], document: string, roots: Set<string>): Map<string, Set<string>> {
  const groups = new Map<string, Set<string>>();
  for (const row of relationships) {
    const relation = readRelationship(row);
    if (relation === undefined) continue;
    recordRoot(roots, document, relation);
    const { from, to, type } = relation;
    const dependency = type === 'DEPENDS_ON' ? to : inverse.has(type) ? from : undefined;
    if (dependency !== undefined) addGroup(groups, dependency, type);
  }
  return groups;
}

function readRelationship(row: unknown) {
  if (!isRecord(row)) return undefined;
  const from = text(row.spdxElementId);
  const to = text(row.relatedSpdxElement);
  const type = text(row.relationshipType);
  return from && to && type ? { from, to, type } : undefined;
}

function recordRoot(roots: Set<string>, document: string, { from, to, type }: NonNullable<ReturnType<typeof readRelationship>>): void {
  if (type === 'DESCRIBES' && from === document) roots.add(to);
  if (type === 'DESCRIBED_BY' && to === document) roots.add(from);
}

function addGroup(groups: Map<string, Set<string>>, dependency: string, label: string): void {
  const previous = groups.get(dependency);
  if (previous) previous.add(label);
  else groups.set(dependency, new Set([label]));
}

function readPackage(entry: unknown, index: number, roots: ReadonlySet<string>, groups: ReadonlyMap<string, Set<string>>): Positioned | undefined {
  if (!isRecord(entry)) throw new Error('An SPDX package must be an object');
  const name = text(entry.name);
  const id = text(entry.SPDXID);
  if (name === undefined || id === undefined) throw new Error('An SPDX package needs a name and SPDXID');
  if (roots.has(id)) return undefined;
  const version = text(entry.versionInfo);
  const license = text(entry.licenseDeclared);
  return { at: ['packages', index], name, ...(version === undefined ? {} : { version }),
    ...(license === undefined ? {} : { license }), groups: [...groups.get(id) ?? []].sort() };
}
