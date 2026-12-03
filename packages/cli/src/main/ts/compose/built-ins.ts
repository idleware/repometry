import type { Plugin } from '@repometry/core/internal/engine/plugin.js';
import { pluginRegistration } from '@repometry/core/internal/usecases/analysis/registered-plugin.js';
import { builtInConfigurations, builtInOptionChecks, builtInPlugins, formerBuiltInPlaces, inspectionLicenseMetadata, legacyLockMetadata, lockReportClaims, lockReportData, readProjectManifest, withLicenseChanges, withRegistryLicenses } from '../plugins/built-in.js';

// The one edge from compose to plugins: everything else in compose reads the built-ins from here.
export { builtInConfigurations, builtInOptionChecks, builtInPlugins, inspectionLicenseMetadata, legacyLockMetadata, lockReportClaims, lockReportData, readProjectManifest, withLicenseChanges };

const defaultIds = new Set(builtInPlugins.map(({ id }) => id));
export const builtInPluginIds: ReadonlySet<string> = defaultIds;

/** Configured built-ins replace their defaults in registration order. A registry plugin adds its licenses to the inventory. */
export function registeredPlugins(additional: readonly Plugin[]): readonly Plugin[] {
  const overrides = new Map(additional.filter(plugin => pluginRegistration(plugin)?.builtIn).map(plugin => [plugin.id, plugin]));
  const builtIns = builtInPlugins.filter(plugin => !additional.includes(plugin)).map(plugin => overrides.get(plugin.id) ?? plugin);
  return withRegistryLicenses(inFormerPlaces([...builtIns, ...additional.filter(plugin => !pluginRegistration(plugin)?.builtIn || !defaultIds.has(plugin.id))]));
}

function inFormerPlaces(plugins: readonly Plugin[]): readonly Plugin[] {
  const moved = plugins.filter(plugin => formerBuiltInPlaces.has(plugin.id));
  if (!moved.length) return plugins;
  const ordered = plugins.filter(plugin => !moved.includes(plugin));
  for (const plugin of moved) {
    const next = ordered.findIndex(({ id }) => id === formerBuiltInPlaces.get(plugin.id));
    ordered.splice(next < 0 ? ordered.length : next, 0, plugin);
  }
  return ordered;
}
