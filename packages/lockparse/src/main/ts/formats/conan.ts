import { isRecord, readJson } from '../json.js';
import { locateJsonSpans } from '../json-spans.js';
import { flatGraph, legacyGraph } from './conan-graph.js';
import type { Pin } from './conan-graph.js';
import type { LockFormat, LockGraph, LockInput, LockPackage } from '../model.js';

export const conan: LockFormat = { id: 'conan', ecosystem: 'conan', files: ['conan.lock'],
  edges: true, direct: true, licenses: false };

function mergePins(pins: readonly Pin[], text: string): readonly LockPackage[] {
  const packages = new Map<string, LockPackage>();
  const spans = locateJsonSpans(text, new Set(pins.map(pin => pin.at)), 5);
  for (const pin of pins) {
    const { coordinate, at, groups, direct, source } = pin;
    const span = spans.get(at);
    if (span === undefined) throw new Error('Missing Conan pin provenance');
    const previous = packages.get(coordinate.id);
    packages.set(coordinate.id, previous ? merged(previous, pin) : { ...coordinate, ...span, groups, direct, source });
  }
  return [...packages.values()];
}

function merged(previous: LockPackage, { groups, direct, source }: Pin): LockPackage {
  return { ...previous, groups: [...new Set([...previous.groups, ...groups])], direct: mergedDirect(previous.direct, direct),
    source: previous.source === 'path' ? previous.source : source };
}

function mergedDirect(previous: LockPackage['direct'], direct: LockPackage['direct']): LockPackage['direct'] {
  if (previous === true || direct === true) return true;
  return previous === 'unknown' || direct === 'unknown' ? 'unknown' : false;
}

export function readConan({ text }: LockInput): LockGraph {
  const raw = readJson(text);
  if (!isRecord(raw) || (raw.version !== '0.4' && raw.version !== '0.5')) throw new Error('Unsupported Conan lockfile');
  const { pins, edges, roots, losses } = raw.version === '0.5' ? flatGraph(raw) : legacyGraph(raw);
  const packages = mergePins(pins, text);
  if (packages.length) losses.push('licenses');
  return { format: 'conan', ecosystem: 'conan', packages, edges: [...new Map(edges.map(edge => [
    JSON.stringify([edge.from, edge.to]), edge,
  ])).values()], roots, losses };
}
