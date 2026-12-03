import { licenseImportFormats } from '@repometry/core/internal/model/license-evidence.js';
import { dependencyFacts, directFlags, licenseSources, registryOrigins, sourceKinds } from '@repometry/core/internal/model/dependency-inventory.js';

export { maxLicenseLength } from '@repometry/core/internal/model/license-evidence.js';
export { dependencySources } from '@repometry/core/internal/model/dependency-inventory.js';
export type { Dependency, DependencySource, RawDependencySource } from '@repometry/core/internal/model/dependency-inventory.js';

const count = { type: 'integer', minimum: 0 } as const;
const group = { type: 'object', additionalProperties: false, required: ['name', 'count'],
  properties: { name: { type: 'string', minLength: 1 }, count } } as const;
const licenseKinds = { type: 'object', additionalProperties: false, required: ['osi', 'other', 'unknown'],
  properties: { osi: count, other: count, unknown: count } } as const;
const dependency = {
  type: 'object', additionalProperties: false, required: ['name', 'groups', 'line', 'endLine'],
  properties: {
    name: { type: 'string', minLength: 1 }, version: { type: 'string' }, license: { type: 'string' }, overlongLicense: { const: true },
    groups: { type: 'array', items: { type: 'string', minLength: 1 }, uniqueItems: true }, line: { type: 'integer', minimum: 1 }, endLine: { type: 'integer', minimum: 1 },
  },
} as const;

export const legacyDependencySourcesSchema = {
  type: 'array',
  items: { type: 'object', additionalProperties: false, required: ['path', 'packages', 'groups', 'licenseKinds'],
    properties: { path: { type: 'string', minLength: 1 }, packages: { type: 'array', items: dependency }, unverified: { const: true }, format: { enum: licenseImportFormats }, groups: { type: 'array', items: group }, licenseKinds } },
} as const;

const text = { type: 'string', minLength: 1 } as const;
// Reports declare the registry license source only when a registry plugin took part, so other reports keep their bytes.
const localLicenseSources = licenseSources.filter(source => source !== 'registry');
const nodeFields = { id: text, direct: { enum: directFlags }, source: { enum: sourceKinds }, integrity: text,
  licenseSource: { enum: localLicenseSources }, registryOrigin: { enum: registryOrigins },
  hasIntegrity: { type: 'boolean' }, installScripts: { type: 'boolean' }, deprecated: { type: 'string' } };
const edge = { type: 'object', additionalProperties: false, required: ['from', 'to'], properties: { from: text, to: text } } as const;
const graphLosses = ['edges', 'roots', 'direct', 'groups', 'licenses', 'resolution', 'integrity'] as const;
const lockfile = {
  type: 'object', additionalProperties: false, required: ['format', 'ecosystem', 'roots', 'edges', 'losses'],
  properties: { format: text, ecosystem: text, roots: { type: 'array', items: text, uniqueItems: true },
    edges: { type: 'array', items: edge }, losses: { type: 'array', items: { enum: graphLosses }, uniqueItems: true } },
} as const;

function sourcesSchema(fields: Omit<typeof nodeFields, 'licenseSource'> & { readonly licenseSource: { readonly enum: readonly string[] } }) {
  return {
    ...legacyDependencySourcesSchema,
    items: { ...legacyDependencySourcesSchema.items, properties: { ...legacyDependencySourcesSchema.items.properties,
      lockfile, facts: { type: 'array', items: { enum: dependencyFacts }, uniqueItems: true },
      packages: { type: 'array', items: { ...dependency, properties: { ...dependency.properties, ...fields } } },
    } },
  } as const;
}

export const dependencySourcesSchema = sourcesSchema(nodeFields);
export const registryDependencySourcesSchema = sourcesSchema({ ...nodeFields, licenseSource: { enum: [...licenseSources] } });
