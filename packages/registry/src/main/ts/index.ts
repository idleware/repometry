import { pluginManifestSchema } from '@repometry/core';
import type { DataContract, PluginManifest } from '@repometry/core';
import { dependencyRegistry, dependencyRegistryRecords, registryLicenses } from '@repometry/core/internal/model/dependency-registry.js';
import { licenseFiles } from '@repometry/core/internal/model/license-evidence.js';
import { isRecord } from '@repometry/core/internal/model/plugin-data.js';
import { RegistrySession } from './lookup.js';
import { scanRegistries } from './scan.js';
import type { RegistryScan } from './scan.js';

const scan: DataContract<RegistryScan> = { id: 'repometry.dependency-registry-scan/v1',
  accepts: (value): value is RegistryScan => isRecord(value) && registryLicenses.accepts(value.licenses)
    && dependencyRegistryRecords.accepts(value.records) && dependencyRegistry.accepts(value.summary) };

const count = { type: 'integer', minimum: 0 };
const text = { type: 'string', minLength: 1 };
const summarySchema = {
  type: 'object', additionalProperties: false, required: ['resolved', 'notFound', 'unresolved', 'skipped'],
  properties: { resolved: count, notFound: count, unresolved: count, skipped: count, reason: text },
};
const recordSchema = {
  type: 'array', items: { type: 'object', additionalProperties: false, required: ['ecosystem', 'name', 'version', 'fetchedAt'],
    properties: { ecosystem: text, name: text, version: text, license: text, authors: { type: 'array', items: text },
      publishedAt: text, fetchedAt: text } },
};

const manifest: PluginManifest = {
  schema: pluginManifestSchema, id: 'registry', category: 'legal',
  create(_options, { matchesPath }): Awaited<ReturnType<PluginManifest['create']>> {
    const session = new RegistrySession();
    return {
      produces: [
        { contract: scan.id, persistence: 'transient' },
        { contract: registryLicenses.id, persistence: 'transient' },
        { contract: dependencyRegistry.id, persistence: 'report', valueSchema: summarySchema },
        { contract: dependencyRegistryRecords.id, persistence: 'report', valueSchema: recordSchema },
      ],
      operations: [{
        id: 'query', role: 'provider', scope: 'repository', inputs: { lockfiles: licenseFiles }, output: scan,
        async execute(context) {
          const result = await scanRegistries(context.read('lockfiles', licenseFiles), { session, include: matchesPath });
          const { unresolved, reason } = result.summary;
          if (unresolved > 0) {
            context.emitDiagnostic?.(`Registry metadata not resolved for ${unresolved} ${unresolved === 1 ? 'dependency' : 'dependencies'}: ${reason}`);
          }
          return result;
        },
      }, {
        // The licenses plugin reads these into the dependency inventory and judges them with its policy.
        id: 'licenses', role: 'provider', scope: 'repository', inputs: { scan }, output: registryLicenses,
        execute: context => context.read('scan', scan).licenses,
      }, {
        id: 'summary', role: 'inspection', scope: 'repository', inputs: { scan }, output: dependencyRegistry,
        execute: context => context.read('scan', scan).summary,
      }, {
        id: 'records', role: 'inspection', scope: 'repository', inputs: { scan }, output: dependencyRegistryRecords,
        execute: context => context.read('scan', scan).records,
      }],
    };
  },
};

export default manifest;
