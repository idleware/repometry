import {
  checkedDependencies, licenseFiles, licenseLockNames, checkedProjectLicense, projectLicenseFiles,
  bundledPlugin, pluginManifestSchema, type InspectionInputs, type Plugin, registryLicenses,
  type BundledManifest, authorFindingResult as findingResult, writeFindings,
  type AuthorFindingResult as FindingResult, isRecord, type JsonValue,
} from '@repometry/core/internal/inspection-plugin.js';
import { dependencySources, dependencySourcesSchema, maxLicenseLength, registryDependencySourcesSchema } from './dependencies.js';
import type { Dependency, DependencySource } from './dependencies.js';
import { readInventory } from './dependency-inventory.js';
import { dependencyChains } from './dependency-chain.js';
import { missingPackageLicense, packageStoreHint } from './package-store-licenses.js';
import { checkProjectLicense, projectLicenseCheck, projectLicenseResult, projectLicenseResultSchema } from './project-license.js';
import { changedLicenseCheck } from './review-license.js';
import { licenseDecision, licenseListVersion, licensePolicy, policySchema } from './policy.js';
import type { PolicyOptions } from './policy.js';

const id = 'licenses';
const checks = [
  { id: projectLicenseCheck, description: 'A required project license file is missing or an identified license differs from a manifest declaration.' },
  { id: changedLicenseCheck, description: 'The declared license of a dependency changed between the two sides of a review.' },
  { id: 'denied-license', description: 'A dependency declares a license outside the configured policy.' },
  { id: 'unknown-license', description: 'A dependency license is missing or could not be identified.' },
  { id: 'unverified-dependencies', description: 'A lockfile lists dependencies without license metadata.' },
];
const licenseTextPlaces = new Map<string | undefined, string>([
  ['go-module-cache', 'the Go module cache'], ['package-store-fingerprint', 'the locally installed package']]);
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

function checkDependencies(sources: readonly DependencySource[], policy: ReturnType<typeof licensePolicy>): FindingResult {
  const findings: FindingResult['findings'][number][] = [];
  const measurements: FindingResult['measurements'][number][] = [];
  const ignored: NonNullable<FindingResult['ignored']>[number][] = [];
  for (const source of sources) {
    measurements.push({ definition: checkedDependencies, target: 'file', path: source.path, value: source.packages.length });
    sourceFindings(source, policy, findings, ignored);
  }
  return { findings, measurements, ...(ignored.length ? { ignored } : {}) };
}

/** Appends the findings of one lockfile, and the index and reason of each one a policy exception ignores. */
function sourceFindings(source: DependencySource, policy: ReturnType<typeof licensePolicy>,
  findings: FindingResult['findings'][number][], ignored: NonNullable<FindingResult['ignored']>[number][]): void {
  const { path, packages, unverified, lockfile } = source;
  const install = lockfile === undefined ? undefined : packageStoreHint(lockfile.format);
  if (unverified) {
    findings.push({ check: 'unverified-dependencies', level: 'low', path, anchor: '(file)', message: unverifiedMessage(source, install) });
  }
  const chain = dependencyChains(source);
  // The unverified finding counts these. Without an install, only rows with registry licenses are left to judge.
  const skipMissing = unverified || install !== undefined;
  for (const dependency of packages) {
    if (skipMissing && missingPackageLicense(dependency)) continue;
    const finding = dependencyFinding(path, dependency, policy, chain);
    if (finding === undefined) continue;
    const reason = policy.exceptions.get(dependencyLabel(dependency)) ?? policy.exceptions.get(dependency.name);
    if (reason !== undefined) ignored.push({ index: findings.length, reason });
    findings.push(finding);
  }
}

function unverifiedMessage({ packages, lockfile }: DependencySource, install: string | undefined): string {
  if (lockfile === undefined) return 'This lockfile has no supported dependency license data. Import an SBOM to check the dependencies.';
  const count = packages.filter(missingPackageLicense).length;
  const hint = install === undefined ? 'Import an SBOM to check the licenses.' : 'Run ' + install + ', or import an SBOM, to check the licenses.';
  return 'No license data for ' + count + ' ' + lockfile.ecosystem + (count === 1 ? ' dependency' : ' dependencies')
    + ' in this lockfile. ' + hint;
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

function findingMessage(label: string, { license, licenseSource, overlongLicense }: Dependency,
  decision: ReturnType<typeof licenseDecision>, preset: string): string {
  if (overlongLicense) return `${label} declares a license expression longer than ${maxLicenseLength} characters.`;
  if (license === undefined) {
    const where = licenseTextPlaces.get(licenseSource);
    return where === undefined ? label + ' declares no license.' : label + ' has no recognized license text in ' + where + '.';
  }
  if (license === 'UNLICENSED') return `${label} is unlicensed, which the ${preset} policy does not allow.`;
  if (decision === 'denied') return `${label} is licensed under ${license}, which the ${preset} policy does not allow.`;
  if (decision === 'unclassified') return `${label} declares ${license}, which the ${preset} policy could not classify. Add the unclassified SPDX identifier to allow or deny.`;
  return `${label} declares ${license}, which could not be identified as a valid SPDX expression.`;
}

