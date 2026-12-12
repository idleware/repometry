import type { JsonValue } from '@repometry/core/internal/model/plugin-data.js';
import {
  createCoverage, diffCoverage, duplication, githubSource, gitlabSource, licenses, localSource, maintainability,
  notices, npmSupplyChain, rejectRemovedLicenseOptions, secrets, structure, withRegistryLicenses,
} from '@repometry/inspections/internal/built-ins.js';
import type { Plugin, PluginConfigSchema } from '@repometry/core/internal/engine/plugin.js';
import { bundledPlugin } from '@repometry/core/internal/engine/plugin-manifest.js';
import { duplicationOptionsSchema, structuralOptionsSchema, withDuplicationSettings } from '@repometry/core/internal/profile/maintainability.js';
import { pluginRegistration } from '@repometry/core/internal/analysis-configuration.js';
import reportSchema from '@repometry/report/internal/schemas/report-v2.schema.json' with { type: 'json' };

const { lcovLines, lcovLineRanges, lcovHitRuns, lcovFunctionCalls } = reportSchema.$defs;
export const coverage = createCoverage({ ...lcovLines, $defs: { lcovLineRanges, lcovHitRuns, lcovFunctionCalls } });

// The review path uses the importer kind, which is also part of existing inspection profiles.
const licensePlugin = licenses();
export const builtInOptionChecks = new Map([[licensePlugin.id, rejectRemovedLicenseOptions]]);
export const builtInConfigurations = new Map<string, (options: JsonValue) => Plugin>([[licensePlugin.id, licenses],
  ['maintainability', maintainability], ['duplication', duplication]]);
/** Kept out of the plugins: their manifests identify saved inspections, which a new schema would make outdated. */
export const builtInOptionSchemas = new Map<string, PluginConfigSchema>([
  ['maintainability', structuralOptionsSchema], ['duplication', duplicationOptionsSchema]]);

const lcov: Plugin = { ...bundledPlugin(coverage), kinds: ['coverage', 'import'] };

/** The built-in plugins in run order. They include no language: distributions bundle language plugins. */
export const builtInPlugins: readonly Plugin[] = [bundledPlugin(structure), maintainability(), duplication(), lcov, bundledPlugin(diffCoverage),
  secrets, npmSupplyChain, licensePlugin, notices, githubSource, gitlabSource, localSource];
/**
 * The JavaScript, GitHub Actions and Dockerfile plugins were built in. Wherever they come from, each runs before the first
 * of the plugins it used to precede that is present, so reports and inspection profiles keep their plugin order.
 */
const formerBuiltInPlaces: ReadonlyMap<string, readonly string[]> = new Map([['babel-syntax', ['structure']],
  ['js-security', ['actions-security', 'npm-supply-chain']], ['actions-security', ['npm-supply-chain']], ['dockerfile', ['licenses']]]);
export {
  inspectionLicenseMetadata, legacyLockMetadata, lockReportClaims, lockReportData, readProjectManifest, withLicenseChanges,
} from '@repometry/inspections/internal/built-ins.js';

export const builtInPluginIds: ReadonlySet<string> = new Set(builtInPlugins.map(({ id }) => id));

/** Configured built-ins replace their defaults in registration order. A registry plugin adds its licenses to the inventory. */
export function registeredPlugins(additional: readonly Plugin[]): readonly Plugin[] {
  const overrides = new Map(additional.filter(plugin => pluginRegistration(plugin)?.builtIn).map(plugin => [plugin.id, plugin]));
  const builtIns = builtInPlugins.filter(plugin => !additional.includes(plugin)).map(plugin => overrides.get(plugin.id) ?? plugin);
  return withDuplicationSettings(withRegistryLicenses(inFormerPlaces([...builtIns,
    ...additional.filter(plugin => !pluginRegistration(plugin)?.builtIn || !builtInPluginIds.has(plugin.id))])));
}

function inFormerPlaces(plugins: readonly Plugin[]): readonly Plugin[] {
  const moved = plugins.filter(plugin => formerBuiltInPlaces.has(plugin.id));
  if (!moved.length) return plugins;
  const ordered = plugins.filter(plugin => !moved.includes(plugin));
  for (const plugin of moved) {
    const next = formerBuiltInPlaces.get(plugin.id)!.map(id => ordered.findIndex(other => other.id === id)).find(index => index >= 0);
    ordered.splice(next ?? ordered.length, 0, plugin);
  }
  return ordered;
}
