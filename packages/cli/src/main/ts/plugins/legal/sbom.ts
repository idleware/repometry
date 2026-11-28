import { isRecord } from '@repometry/core/internal/engine/plugin.js';
import type { LicenseImportFormat } from '@repometry/core/internal/model/license-evidence.js';
import { locateJsonSpans, pointer } from '../json-spans.js';
import type { Dependency } from './dependencies.js';

type JsonPath = readonly (string | number)[];
type Positioned = Omit<Dependency, 'line' | 'endLine'> & { readonly at: JsonPath };

export function readSbom(format: LicenseImportFormat, text: string): Dependency[] {
  const value: unknown = JSON.parse(text);
  if (!isRecord(value)) throw new Error('The SBOM must be a JSON object');
  const dependencies = format === 'cyclonedx' ? cyclone(value) : spdx(value);
  const wanted = new Set(dependencies.map(({ at }) => pointer(at)));
  if (wanted.size === 0) return [];
  const depth = dependencies.reduce((max, { at }) => Math.max(max, at.length), 0);
  const ranges = locateJsonSpans(text, wanted, depth);
  return dependencies.map(({ at, ...entry }) => ({ ...entry, ...ranges.get(pointer(at)) ?? { line: 1, endLine: 1 } }));
}

function entries(value: unknown, name: string): readonly unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(name + ' must be an array');
  return value;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function cyclone(value: Record<string, unknown>): Positioned[] {
  if (value.bomFormat !== 'CycloneDX' || !['1.4', '1.5', '1.6'].some(version => version === value.specVersion)) {
    throw new Error('Expected CycloneDX JSON version 1.4, 1.5 or 1.6');
  }
  const root = isRecord(value.metadata) && isRecord(value.metadata.component) ? value.metadata.component : undefined;
  const rootId = text(root?.['bom-ref']);
  const stack: { entry: unknown; at: JsonPath }[] = [];
  function add(components: unknown, prefix: JsonPath): void {
    const array = entries(components, 'CycloneDX components');
    for (let index = array.length - 1; index >= 0; index--) stack.push({ entry: array[index], at: [...prefix, index] });
  }
  add(root?.components, ['metadata', 'component', 'components']);
  add(value.components, ['components']);
  const dependencies: Positioned[] = [];
  const seen = new Set<string>();
  while (stack.length) {
    const { entry, at } = stack.pop()!;
    if (!isRecord(entry)) throw new Error('A CycloneDX component must be an object');
    const name = text(entry.name);
    if (name === undefined) throw new Error('A CycloneDX component needs a name');
    const id = text(entry['bom-ref']);
    add(entry.components, [...at, 'components']);
    if (id !== undefined && (id === rootId || seen.has(id))) continue;
    if (id !== undefined) seen.add(id);
    const group = text(entry.group);
    const version = text(entry.version);
    const license = cycloneLicense(entry.licenses);
    dependencies.push({ at, name: group && !name.startsWith(group + '/') ? group + '/' + name : name,
      ...(version === undefined ? {} : { version }), ...(license === undefined ? {} : { license }), dev: entry.scope === 'excluded' });
  }
  return dependencies;
}

function cycloneLicense(value: unknown): string | undefined {
  const licenses = entries(value, 'CycloneDX licenses');
  const declarations = new Set(licenses.flatMap(entry => {
    if (!isRecord(entry)) return [];
    if (isRecord(entry.license)) {
      const license = entry.license;
      const value = text(license.id) ?? text(license.name);
      return license.acknowledgement !== 'concluded' && value !== undefined ? [value] : [];
    }
    const expression = text(entry.expression);
    return entry.acknowledgement !== 'concluded' && expression !== undefined ? [expression] : [];
  }));
  return declarations.size ? [...declarations].join(', ') : undefined;
}

function spdx(value: Record<string, unknown>): Positioned[] {
  if (value.spdxVersion !== 'SPDX-2.3') throw new Error('Expected SPDX 2.3 JSON');
  const roots = new Set(entries(value.documentDescribes, 'SPDX documentDescribes').filter(id => typeof id === 'string'));
  const runtime = new Set<string>();
  const development = new Set<string>();
  const document = text(value.SPDXID) ?? 'SPDXRef-DOCUMENT';
  for (const row of entries(value.relationships, 'SPDX relationships')) {
    if (!isRecord(row)) continue;
    const from = text(row.spdxElementId);
    const to = text(row.relatedSpdxElement);
    if (from === undefined || to === undefined) continue;
    switch (row.relationshipType) {
      case 'DESCRIBES': if (from === document) roots.add(to); break;
      case 'DESCRIBED_BY': if (to === document) roots.add(from); break;
      case 'DEV_DEPENDENCY_OF':
      case 'TEST_DEPENDENCY_OF': development.add(from); break;
      case 'DEPENDENCY_OF':
      case 'RUNTIME_DEPENDENCY_OF':
      case 'OPTIONAL_DEPENDENCY_OF':
      case 'PROVIDED_DEPENDENCY_OF':
      case 'BUILD_DEPENDENCY_OF': runtime.add(from); break;
      case 'DEPENDS_ON': runtime.add(to); break;
    }
  }
  return entries(value.packages, 'SPDX packages').flatMap((entry, index) => {
    if (!isRecord(entry)) throw new Error('An SPDX package must be an object');
    const name = text(entry.name);
    const id = text(entry.SPDXID);
    if (name === undefined || id === undefined) throw new Error('An SPDX package needs a name and SPDXID');
    if (roots.has(id)) return [];
    const version = text(entry.versionInfo);
    const license = text(entry.licenseDeclared);
    return [{ at: ['packages', index], name, ...(version === undefined ? {} : { version }),
      ...(license === undefined ? {} : { license }), dev: development.has(id) && !runtime.has(id) }];
  });
}
