import { isRecord } from '@repometry/core/internal/engine/plugin.js';
import { spdxFromKnownName } from '@repometry/core/internal/model/license-names.js';
import { entries, text } from './sbom-model.js';
import type { JsonPath, Positioned } from './sbom-model.js';

type Component = { readonly entry: unknown; readonly at: JsonPath };

export function cyclone(value: Record<string, unknown>): Positioned[] {
  if (value.bomFormat !== 'CycloneDX' || !['1.4', '1.5', '1.6'].some(version => version === value.specVersion)) {
    throw new Error('Expected CycloneDX JSON version 1.4, 1.5 or 1.6');
  }
  const root = isRecord(value.metadata) && isRecord(value.metadata.component) ? value.metadata.component : undefined;
  const rootId = text(root?.['bom-ref']);
  const stack: Component[] = [];
  addComponents(stack, root?.components, ['metadata', 'component', 'components']);
  addComponents(stack, value.components, ['components']);
  const dependencies: Positioned[] = [];
  const seen = new Set(rootId === undefined ? [] : [rootId]);
  while (stack.length) {
    const { entry, at } = stack.pop()!;
    if (!isRecord(entry)) throw new Error('A CycloneDX component must be an object');
    addComponents(stack, entry.components, [...at, 'components']);
    const component = readComponent(entry, at, seen);
    if (component) dependencies.push(component);
  }
  return dependencies;
}

function addComponents(stack: Component[], components: unknown, prefix: JsonPath): void {
  const array = entries(components, 'CycloneDX components');
  for (let index = array.length - 1; index >= 0; index--) stack.push({ entry: array[index], at: [...prefix, index] });
}

function readComponent(entry: Record<string, unknown>, at: JsonPath, seen: Set<string>): Positioned | undefined {
  const name = text(entry.name);
  if (name === undefined) throw new Error('A CycloneDX component needs a name');
  const id = text(entry['bom-ref']);
  if (id !== undefined && seen.has(id)) return undefined;
  if (id !== undefined) seen.add(id);
  const group = text(entry.group);
  const version = text(entry.version);
  const license = cycloneLicense(entry.licenses);
  const scope = text(entry.scope);
  return { at, name: group && !name.startsWith(group + '/') ? group + '/' + name : name,
    ...(version === undefined ? {} : { version }), ...(license === undefined ? {} : { license }), groups: scope === undefined ? [] : [scope] };
}

function cycloneLicense(value: unknown): string | undefined {
  const licenses = entries(value, 'CycloneDX licenses');
  const declarations = new Set(licenses.flatMap(entry => {
    if (!isRecord(entry)) return [];
    if (isRecord(entry.license)) {
      const license = entry.license;
      // An id is SPDX already; a name reads as its SPDX id only when it names one known license exactly.
      const name = text(license.name);
      const value = text(license.id) ?? (name === undefined ? undefined : spdxFromKnownName(name) ?? name);
      return license.acknowledgement !== 'concluded' && value !== undefined ? [value] : [];
    }
    const expression = text(entry.expression);
    return entry.acknowledgement !== 'concluded' && expression !== undefined ? [expression] : [];
  }));
  return declarations.size ? [...declarations].join(', ') : undefined;
}
