import { dependencySources } from '@repometry/core/internal/model/dependency-inventory.js';
import { licenseFiles } from '@repometry/core/internal/model/license-evidence.js';
import { bundledPlugin, pluginManifestSchema } from '@repometry/core/internal/engine/plugin-manifest.js';
import type { BundledManifest } from '@repometry/core/internal/engine/plugin-manifest.js';
import { findingResult } from '@repometry/core/internal/engine/author-contracts.js';
import type { DataContract, Plugin } from '@repometry/core/internal/engine/plugin.js';
import { isRecord } from '@repometry/core/internal/model/plugin-data.js';
import { dependencyAdvisories } from '@repometry/core/internal/model/dependency-advisory.js';
import type { AdvisoryLookup, AdvisoryStore } from '@repometry/core/internal/model/dependency-advisory.js';
import { advisoryRule, scanAdvisories } from './scan.js';
import type { AdvisoryScan } from './scan.js';
import type { OsvClient } from './osv.js';
import { AdvisorySession } from './lookup.js';
import { publicRegistryOrigins } from '../legal/public-registry-origins.js';

export const advisoryPluginId = 'advisories';

const scan: DataContract<AdvisoryScan> = { id: 'repometry.dependency-advisory-scan/v1',
  accepts: (value): value is AdvisoryScan => isRecord(value) && dependencyAdvisories.accepts(value.result)
    && findingResult.accepts({ measurements: [], findings: value.findings }) };

const linkSchema = {
  type: 'object', additionalProperties: false, required: ['source', 'package', 'ids'],
  properties: { source: { type: 'integer', minimum: 0 }, package: { type: 'string', minLength: 1 },
    ids: { type: 'array', minItems: 1, uniqueItems: true, items: { type: 'string', minLength: 1 } } },
};
const resultSchema = {
  type: 'object', additionalProperties: false, required: ['state', 'source', 'unchecked'],
  properties: {
    state: { enum: ['checked', 'not-checked'] }, source: { const: 'osv.dev' }, unchecked: { type: 'integer', minimum: 0 },
    checkedAt: { type: 'string', minLength: 1 }, links: { type: 'array', items: linkSchema },
    reason: { type: 'string', minLength: 1 },
  },
  if: { properties: { state: { const: 'checked' } } },
  then: { required: ['checkedAt', 'links'], not: { required: ['reason'] } },
  else: { required: ['reason'], not: { anyOf: [{ required: ['checkedAt'] }, { required: ['links'] }] } },
};

export function advisories(getStore?: () => AdvisoryStore | undefined, include?: (path: string) => boolean,
  client?: OsvClient, lookup?: AdvisoryLookup): Plugin {
  return bundledPlugin({
    schema: pluginManifestSchema, id: advisoryPluginId, version: '1.0.0', category: 'security', tools: { osv: 'v1' },
    checks: [{ id: advisoryRule, description: 'A public registry dependency version matches a known advisory.' }],
    create: (): ReturnType<BundledManifest['create']> => ({
      produces: [
        { contract: scan.id, persistence: 'transient' },
        { contract: dependencyAdvisories.id, persistence: 'report', valueSchema: resultSchema },
        { contract: findingResult.id, persistence: 'report' },
      ],
      operations: [{
        id: 'query', role: 'provider', scope: 'repository', inputs: { dependencies: dependencySources, lockfiles: licenseFiles }, output: scan,
        async execute(context) {
          const origins = await publicRegistryOrigins(context.read('lockfiles', licenseFiles));
          const checked = await scanAdvisories(context.read('dependencies', dependencySources), origins,
            { store: getStore?.(), lookup: lookup ?? new AdvisorySession(client), include });
          if (checked.result.state === 'not-checked') context.emitDiagnostic?.('Advisories not checked: ' + checked.result.reason);
          return checked;
        },
      }, {
        id: 'links', role: 'inspection', scope: 'repository', inputs: { scan }, output: dependencyAdvisories,
        execute: context => context.read('scan', scan).result,
      }, {
        id: 'findings', role: 'inspection', scope: 'repository', inputs: { scan }, output: findingResult,
        execute: context => ({ measurements: [], findings: context.read('scan', scan).findings }),
      }],
    }),
  });
}
