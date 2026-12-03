import { checkedDependencies, licenseFiles, licenseLockNames } from '@repometry/core/internal/model/license-evidence.js';
import { checkedProjectLicense, projectLicenseFiles } from '@repometry/core/internal/model/project-license.js';
import { bundledPlugin, pluginManifestSchema } from '@repometry/core/internal/engine/plugin-manifest.js';
import type { InspectionInputs, Plugin } from '@repometry/core/internal/engine/plugin.js';
import { registryLicenses } from '@repometry/core/internal/model/dependency-registry.js';
import type { RegistryLicense } from '@repometry/core/internal/model/dependency-registry.js';
import type { BundledManifest } from '@repometry/core/internal/engine/plugin-manifest.js';
import { findingResult, writeFindings } from '@repometry/core/internal/engine/author-contracts.js';
import type { FindingResult } from '@repometry/core/internal/engine/author-contracts.js';
import { isRecord } from '@repometry/core/internal/model/plugin-data.js';
import type { JsonValue } from '@repometry/core/internal/model/plugin-data.js';
import { dependencySources, dependencySourcesSchema, maxLicenseLength, registryDependencySourcesSchema } from './dependencies.js';
import type { Dependency, DependencySource, RawDependencySource } from './dependencies.js';
import { dependencyChains } from './dependency-chain.js';
import { readLockfile } from './lock-inventory.js';
import { missingPackageLicense, packageStoreHint } from './package-store-licenses.js';
import { readSbom } from './sbom.js';
import { checkProjectLicense, projectLicenseCheck, projectLicenseResult, projectLicenseResultSchema } from './project-license.js';
import { changedLicenseCheck } from './review-license.js';
import { licenseDecision, licenseKind, licenseListVersion, licensePolicy, policySchema } from './policy.js';
import type { PolicyOptions } from './policy.js';

const id = 'licenses';
const checks = [
  { id: projectLicenseCheck, description: 'A required project license file is missing or an identified license differs from a manifest declaration.' },
  { id: changedLicenseCheck, description: 'The declared license of a dependency changed between the two sides of a review.' },
  { id: 'denied-license', description: 'A dependency declares a license outside the configured policy.' },
  { id: 'unknown-license', description: 'A dependency license is missing or could not be identified.' },
  { id: 'unverified-dependencies', description: 'A lockfile lists dependencies without license metadata.' },
];
const checked = {
  id: checkedDependencies, label: 'Checked dependencies', unit: 'count', scope: 'file',
  aggregate: 'sum', better: 'none', group: 'Legal',
} as const;

const projectChecked = {
  id: checkedProjectLicense, label: 'Project license checked', unit: 'count', scope: 'file',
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
          { contract: projectLicenseResult.id, persistence: 'report', valueSchema: projectLicenseResultSchema, metrics: [projectChecked] },
        ],
        operations: [{
          id: 'read', role: 'provider', scope: 'repository', inputs: { licenseFiles }, output: dependencySources,
          execute: context => readInventory(context),
        }, {
          id: 'check', role: 'inspection', scope: 'repository', inputs: { dependencies: dependencySources }, output: findingResult,
          execute: context => checkDependencies(context.read('dependencies', dependencySources), policy),
        }, {
          id: projectLicenseCheck, role: 'inspection', scope: 'repository', inputs: { projectLicenseFiles }, output: projectLicenseResult,
          execute: context => writeFindings(checkProjectLicense(context.read('projectLicenseFiles', projectLicenseFiles)), id, 'legal'),
        }],
      }),
    }),
    claims: { globs: licenseLockNames.map(name => '**/' + name), scanOnly: true },
    ...(options === undefined ? {} : { settings: options }),
  };
}

async function readInventory(context: InspectionInputs, registry: readonly RegistryLicense[] = []): Promise<DependencySource[]> {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const inventory: DependencySource[] = [];
  for (const input of context.read('licenseFiles', licenseFiles)) {
    const { path, bytes, format, normalized } = input;
    if (normalized !== undefined) {
      inventory.push(normalized);
      continue;
    }
    try {
      const text = decoder.decode(bytes);
      const found = new Map(registry.filter(row => row.path === path).map(row => [row.id, row.license]));
      const sources = format === undefined ? await readLockfile(input, text, found) : [{ path, format, packages: readSbom(format, text) }];
      for (const source of sources) inventory.push(inventorySource(source));
    } catch (error) {
      context.emitDiagnostic?.('Unable to read ' + (format ?? 'lockfile') + ' license metadata: ' + (error instanceof Error ? error.message : String(error)), path);
    }
  }
  return inventory;
}

/**
 * With a plugin that resolves registry licenses, the inventory reads them: a license the lockfile declares or the local
 * package store holds wins, and the rest join with the registry as their source. Without one, nothing changes.
 */
export function withRegistryLicenses(plugins: readonly Plugin[]): readonly Plugin[] {
  if (!plugins.some(plugin => plugin.operations.some(({ output }) => output.id === registryLicenses.id))) return plugins;
  return plugins.map(plugin => plugin.id !== id ? plugin : { ...plugin,
    produces: plugin.produces.map(product => product.contract === dependencySources.id ? { ...product, schema: registryDependencySourcesSchema } : product),
    operations: plugin.operations.map(operation => operation.id !== 'read' ? operation : { ...operation,
      inputs: { ...operation.inputs, registry: registryLicenses },
      execute: (context: InspectionInputs) => readInventory(context, context.read('registry', registryLicenses)) }) });
}

/** The list of checks remains complete in plugin discovery. Reports record the project rule when its input was present. */
export function inspectionLicenseMetadata(plugin: Plugin, hasProjectLicense: boolean): Plugin {
  if (plugin.id !== id) return plugin;
  return { ...plugin,
    rules: plugin.rules?.filter(rule => rule.id !== changedLicenseCheck && (hasProjectLicense || rule.id !== projectLicenseCheck)),
    produces: hasProjectLicense ? plugin.produces : plugin.produces?.filter(({ contract }) => contract !== projectLicenseResult.id) };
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
  for (const source of sources) {
    const { path, packages, unverified, lockfile } = source;
    const install = lockfile === undefined ? undefined : packageStoreHint(lockfile.format);
    measurements.push({ definition: checkedDependencies, target: 'file', path, value: packages.length });
    if (unverified) {
      const count = packages.filter(missingPackageLicense).length;
      const hint = install === undefined ? 'Import an SBOM to check the licenses.' : 'Run ' + install + ', or import an SBOM, to check the licenses.';
      const message = lockfile === undefined
        ? 'This lockfile has no supported dependency license data. Import an SBOM to check the dependencies.'
        : 'No license data for ' + count + ' ' + lockfile.ecosystem + (count === 1 ? ' dependency' : ' dependencies')
          + ' in this lockfile. ' + hint;
      findings.push({ check: 'unverified-dependencies', level: 'low', path, anchor: '(file)', message });
    }
    const chain = dependencyChains(source);
    for (const dependency of packages) {
      // The unverified finding counts these. Without an install, only rows with registry licenses are left to judge.
      if ((unverified || install !== undefined) && missingPackageLicense(dependency)) continue;
      const finding = dependencyFinding(path, dependency, policy, chain);
      if (finding === undefined) continue;
      const label = dependencyLabel(dependency);
      const reason = policy.exceptions.get(label) ?? policy.exceptions.get(dependency.name);
      if (reason !== undefined) ignored.push({ index: findings.length, reason });
      findings.push(finding);
    }
  }
  return { findings, measurements, ...(ignored.length ? { ignored } : {}) };
}

function dependencyFinding(path: string, dependency: Dependency, policy: ReturnType<typeof licensePolicy>,
  chain: (id: string | undefined) => string | undefined) {
  const { id, name, license, line, endLine, groups } = dependency;
  const decision = licenseDecision(license, policy);
  if (decision === 'allowed') return undefined;
  const denied = decision === 'denied';
  const route = denied ? chain(id) : undefined;
  const message = findingMessage(dependencyLabel(dependency), dependency, decision, policy.preset);
  return { check: denied ? 'denied-license' : 'unknown-license', level: denied ? 'high' as const : 'medium' as const,
    path, line, endLine, anchor: name, groups, message: route === undefined ? message
      : message.slice(0, -1) + ' (brought in by ' + route + ').' };
}

function dependencyLabel({ name, version }: Dependency): string {
  return version === undefined ? name : name + '@' + version;
}

function boundLicense(dependency: Dependency): Dependency {
  if ((dependency.license?.length ?? 0) <= maxLicenseLength) return dependency;
  const { license: _, ...rest } = dependency;
  return { ...rest, overlongLicense: true };
}

function findingMessage(label: string, { license, licenseSource, overlongLicense }: Dependency,
  decision: ReturnType<typeof licenseDecision>, preset: string): string {
  if (overlongLicense) return `${label} declares a license expression longer than ${maxLicenseLength} characters.`;
  if (license === undefined) {
    if (licenseSource === 'go-module-cache') return label + ' has no recognized license text in the Go module cache.';
    if (licenseSource === 'package-store-fingerprint') return label + ' has no recognized license text in the locally installed package.';
    return label + ' declares no license.';
  }
  if (license === 'UNLICENSED') return `${label} is unlicensed, which the ${preset} policy does not allow.`;
  if (decision === 'denied') return `${label} is licensed under ${license}, which the ${preset} policy does not allow.`;
  if (decision === 'unclassified') return `${label} declares ${license}, which the ${preset} policy could not classify. Add the unclassified SPDX identifier to allow or deny.`;
  return `${label} declares ${license}, which could not be identified as a valid SPDX expression.`;
}

