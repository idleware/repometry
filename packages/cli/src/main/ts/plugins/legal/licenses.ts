import { checkedDependencies, licenseFiles, licenseLockKind, licenseLockNames } from '@repometry/core/internal/model/license-evidence.js';
import { bundledPlugin, pluginManifestSchema } from '@repometry/core/internal/engine/plugin-manifest.js';
import type { BundledManifest } from '@repometry/core/internal/engine/plugin-manifest.js';
import { findingResult } from '@repometry/core/internal/engine/author-contracts.js';
import type { FindingResult } from '@repometry/core/internal/engine/author-contracts.js';
import { isRecord } from '@repometry/core/internal/model/plugin-data.js';
import type { JsonValue } from '@repometry/core/internal/model/plugin-data.js';
import { dependencySources, dependencySourcesSchema, maxLicenseLength } from './dependencies.js';
import type { Dependency, DependencySource, RawDependencySource } from './dependencies.js';
import { readComposerLock } from './composer-lock.js';
import { listsDependencies } from './unverified-lock.js';
import { readSbom } from './sbom.js';
import { readNpmLock } from './npm-lock.js';
import { licenseDecision, licenseKind, licenseListVersion, licensePolicy, policySchema } from './policy.js';
import type { PolicyOptions } from './policy.js';

const id = 'licenses';
const checks = [
  { id: 'denied-license', description: 'A dependency declares a license outside the configured policy.' },
  { id: 'unknown-license', description: 'A dependency license is missing or could not be identified.' },
  { id: 'unverified-dependencies', description: 'A lockfile lists dependencies without license metadata.' },
];
const checked = {
  id: checkedDependencies, label: 'Checked dependencies', unit: 'count', scope: 'file',
  aggregate: 'sum', better: 'none', group: 'Legal',
} as const;

export function rejectRemovedLicenseOptions(options: JsonValue | undefined): void {
  if (isRecord(options) && Object.hasOwn(options, 'dev')) {
    throw new Error('The licenses dev option was removed. Every dependency is inspected. Switch categories in the report view.');
  }
}

export function licenses(options: JsonValue | undefined = undefined) {
  rejectRemovedLicenseOptions(options);
  const policy = licensePolicy(options as PolicyOptions | undefined);
  return {
    ...bundledPlugin({
      schema: pluginManifestSchema, id, version: '1.0.0', category: 'legal', optionsSchema: policySchema,
      include: licenseLockNames.map(name => '**/' + name), tools: { 'spdx-license-list': licenseListVersion }, checks,
      create: (): ReturnType<BundledManifest['create']> => ({
        produces: [
          { contract: dependencySources.id, persistence: 'report', valueSchema: dependencySourcesSchema },
          { contract: findingResult.id, persistence: 'report', metrics: [checked] },
        ],
        operations: [{
          id: 'read', role: 'provider', scope: 'repository', inputs: { licenseFiles }, output: dependencySources,
          execute(context) {
            return context.read('licenseFiles', licenseFiles).flatMap(({ path, bytes, format }) => {
              try {
                const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
                const sources = format === undefined ? readLockfile(path, text) : [{ path, format, packages: readSbom(format, text) }];
                return sources.map(inventorySource);
              } catch (error) {
                context.emitDiagnostic?.('Unable to read ' + (format ?? 'lockfile') + ' license metadata: ' + (error instanceof Error ? error.message : String(error)), path);
                return [];
              }
            });
          },
        }, {
          id: 'check', role: 'inspection', scope: 'repository', inputs: { dependencies: dependencySources }, output: findingResult,
          execute: context => checkDependencies(context.read('dependencies', dependencySources), policy),
        }],
      }),
    }),
    claims: { globs: licenseLockNames.map(name => '**/' + name), scanOnly: true },
    ...(options === undefined ? {} : { settings: options }),
  };
}

function inventorySource(source: RawDependencySource): DependencySource {
  const kinds = { osi: 0, other: 0, unknown: 0 };
  const groups = new Map<string, number>();
  const packages = source.packages.map(boundLicense);
  for (const item of packages) {
    kinds[licenseKind(item.license)]++;
    for (const group of item.groups) groups.set(group, (groups.get(group) ?? 0) + 1);
  }
  return { ...source, packages, groups: [...groups].map(([name, count]) => ({ name, count })), licenseKinds: kinds };
}

function checkDependencies(sources: readonly DependencySource[], policy: ReturnType<typeof licensePolicy>): FindingResult {
  const findings: FindingResult['findings'][number][] = [];
  const measurements: FindingResult['measurements'][number][] = [];
  const ignored: NonNullable<FindingResult['ignored']>[number][] = [];
  for (const { path, packages, unverified } of sources) {
    measurements.push({ definition: checkedDependencies, target: 'file', path, value: packages.length });
    if (unverified) findings.push({ check: 'unverified-dependencies', level: 'low', path, anchor: '(file)',
      message: 'This lockfile has no supported dependency license data. Import an SBOM to check the dependencies.' });
    for (const dependency of packages) {
      const finding = dependencyFinding(path, dependency, policy);
      if (finding === undefined) continue;
      const label = dependencyLabel(dependency);
      const reason = policy.exceptions.get(label) ?? policy.exceptions.get(dependency.name);
      if (reason !== undefined) ignored.push({ index: findings.length, reason });
      findings.push(finding);
    }
  }
  return { findings, measurements, ...(ignored.length ? { ignored } : {}) };
}

function dependencyFinding(path: string, dependency: Dependency, policy: ReturnType<typeof licensePolicy>) {
  const { name, license, line, endLine, groups } = dependency;
  const decision = licenseDecision(license, policy);
  if (decision === 'allowed') return undefined;
  const denied = decision === 'denied';
  return { check: denied ? 'denied-license' : 'unknown-license', level: denied ? 'high' as const : 'medium' as const,
    path, line, endLine, anchor: name, groups, message: findingMessage(dependencyLabel(dependency), dependency, decision, policy.preset) };
}

function dependencyLabel({ name, version }: Dependency): string {
  return version === undefined ? name : name + '@' + version;
}

function boundLicense(dependency: Dependency): Dependency {
  if ((dependency.license?.length ?? 0) <= maxLicenseLength) return dependency;
  const { license: _, ...rest } = dependency;
  return { ...rest, overlongLicense: true };
}

function findingMessage(label: string, { license, overlongLicense }: Dependency,
  decision: ReturnType<typeof licenseDecision>, preset: string): string {
  if (overlongLicense) return `${label} declares a license expression longer than ${maxLicenseLength} characters.`;
  if (license === undefined) return `${label} declares no license.`;
  if (license === 'UNLICENSED') return `${label} is unlicensed, which the ${preset} policy does not allow.`;
  if (decision === 'denied') return `${label} is licensed under ${license}, which the ${preset} policy does not allow.`;
  if (decision === 'unclassified') return `${label} declares ${license}, which the ${preset} policy could not classify. Add the unclassified SPDX identifier to allow or deny.`;
  return `${label} declares ${license}, which could not be identified as a valid SPDX expression.`;
}

function readLockfile(path: string, text: string): RawDependencySource[] {
  const name = path.slice(path.lastIndexOf('/') + 1);
  switch (licenseLockKind(name)) {
    case 'npm': {
      const packages = readNpmLock(text);
      return [packages === undefined ? { path, packages: [], unverified: true } : { path, packages }];
    }
    case 'composer': return [{ path, packages: readComposerLock(text) }];
    case 'unverified': return listsDependencies(name, text) ? [{ path, packages: [], unverified: true }] : [];
  }
  return [];
}
