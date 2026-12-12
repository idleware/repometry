import { resolve } from 'node:path';
import { dependencySources, licenseFiles, dependencyAdvisories, dependencyAdvisoryRecords } from '@repometry/core/internal/dependencies.js';
import { findingResult, pluginManifestSchema } from '@repometry/core';
import type { DataContract, PluginManifest } from '@repometry/core';
import { isRecord } from '@repometry/core/internal/inputs.js';
import { advisoryRule, scanAdvisories } from './scan.js';
import type { AdvisoryScan } from './scan.js';
import { OsvClient } from './osv.js';
import { GoDatabase } from './go-database.js';
import { AdvisorySession } from './lookup.js';
import { publicRegistryOrigins } from './public-registry-origins.js';

const scan: DataContract<AdvisoryScan> = { id: 'repometry.dependency-advisory-scan/v1',
  accepts: (value): value is AdvisoryScan => isRecord(value) && dependencyAdvisories.accepts(value.result)
    && flagsMatch(value, value.result.state)
    && dependencyAdvisoryRecords.accepts(value.records)
    && findingResult.accepts({ measurements: [], findings: value.findings }) };

/** Only a scan that checked nothing is marked failed, and only one that checked some explains the rest. */
function flagsMatch({ failed, diagnostic }: Record<string, unknown>, state: string): boolean {
  if (failed !== undefined && (failed !== true || state !== 'not-checked')) return false;
  return diagnostic === undefined || (typeof diagnostic === 'string' && state === 'checked');
}

const linkSchema = {
  type: 'object', additionalProperties: false, required: ['source', 'package', 'ids'],
  properties: { source: { type: 'integer', minimum: 0 }, package: { type: 'string', minLength: 1 },
    ids: { type: 'array', minItems: 1, uniqueItems: true, items: { type: 'string', minLength: 1 } } },
};
const groupsSchema = { type: 'array', minItems: 1, uniqueItems: true, items: { type: 'string', minLength: 1 } };

const resultSchema = {
  type: 'object', additionalProperties: false, required: ['state', 'source', 'unchecked'],
  properties: {
    state: { enum: ['checked', 'not-checked'] }, source: { const: 'osv.dev' }, unchecked: { type: 'integer', minimum: 0 },
    checkedAt: { type: 'string', minLength: 1 }, links: { type: 'array', items: linkSchema },
    reason: { type: 'string', minLength: 1 },
    groups: groupsSchema, outsideGroups: { type: 'integer', minimum: 1 },
  },
  dependentRequired: { outsideGroups: ['groups'] },
  if: { properties: { state: { const: 'checked' } } },
  then: { required: ['checkedAt', 'links'], not: { required: ['reason'] } },
  else: { required: ['reason'], not: { anyOf: [{ required: ['checkedAt'] }, { required: ['links'] }] } },
};

const goDatabaseSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    url: { type: 'string', pattern: '^https?://[^/?#]+' }, cacheDir: { type: 'string', minLength: 1 },
    maxAgeMinutes: { type: 'integer', minimum: 0 }, maxSizeMiB: { type: 'integer', minimum: 1, maximum: 1024 },
  },
};

interface Options {
  readonly groups?: readonly string[];
  readonly baseUrl?: string;
  readonly goDatabase?: { readonly url?: string; readonly cacheDir?: string; readonly maxAgeMinutes?: number; readonly maxSizeMiB?: number };
}

const manifest: PluginManifest<Options> = {
  schema: pluginManifestSchema, id: 'advisories', category: 'security', tools: { osv: 'v1' },
  checks: [{ id: advisoryRule, description: 'A dependency version matches a known advisory.' }],
  optionsSchema: { type: 'object', additionalProperties: false,
    properties: { groups: groupsSchema, baseUrl: { type: 'string', minLength: 1 }, goDatabase: goDatabaseSchema } },
  create(options, { root, matchesPath, repometryVersion }): Awaited<ReturnType<PluginManifest['create']>> {
    const lookup = new AdvisorySession(new OsvClient(options?.baseUrl, repometryVersion));
    const { cacheDir, ...goDatabase } = options?.goDatabase ?? {};
    const database = new GoDatabase({ ...goDatabase, ...cacheDir === undefined ? {} : { cacheDir: resolve(root, cacheDir) },
      version: repometryVersion });
    return {
      produces: [
        { contract: scan.id, persistence: 'transient' },
        { contract: dependencyAdvisories.id, persistence: 'report', valueSchema: resultSchema },
        { contract: findingResult.id, persistence: 'report' },
        { contract: dependencyAdvisoryRecords.id, persistence: 'report',
          valueSchema: { type: 'array', items: { type: 'object' } } },
      ],
      operations: [{
        id: 'query', role: 'provider', scope: 'repository', inputs: { dependencies: dependencySources, lockfiles: licenseFiles }, output: scan,
        async execute(context) {
          const origins = await publicRegistryOrigins(context.read('lockfiles', licenseFiles));
          const checked = await scanAdvisories(context.read('dependencies', dependencySources), origins,
            { lookup, database, include: matchesPath, groups: options?.groups });
          if (checked.failed && checked.result.state === 'not-checked') {
            context.emitDiagnostic?.('Advisories not checked: ' + checked.result.reason);
          }
          if (checked.diagnostic !== undefined) context.emitDiagnostic?.(checked.diagnostic);
          return checked;
        },
      }, {
        id: 'links', role: 'inspection', scope: 'repository', inputs: { scan }, output: dependencyAdvisories,
        execute: context => context.read('scan', scan).result,
      }, {
        id: 'records', role: 'inspection', scope: 'repository', inputs: { scan }, output: dependencyAdvisoryRecords,
        execute: context => context.read('scan', scan).records,
      }, {
        id: 'findings', role: 'inspection', scope: 'repository', inputs: { scan }, output: findingResult,
        execute: context => ({ measurements: [], findings: context.read('scan', scan).findings }),
      }],
    };
  },
};

export default manifest;
