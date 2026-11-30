import type { Plugin } from '@repometry/core/internal/engine/plugin.js';
import { pluginRegistration } from './registered-plugin.js';
import { advisories, advisoryPluginId, AdvisorySession, builtInConfigurations, builtInOptionChecks, builtInPlugins, inspectionLicenseMetadata, legacyLockMetadata, lockReportClaims, lockReportData, optInBuiltIns, withLicenseChanges } from '../plugins/built-in.js';

// The one edge from compose to plugins: everything else in compose reads the built-ins from here.
export { advisories, advisoryPluginId, AdvisorySession, builtInConfigurations, builtInOptionChecks, builtInPlugins, inspectionLicenseMetadata, legacyLockMetadata, lockReportClaims, lockReportData, optInBuiltIns, withLicenseChanges };

const defaultIds = new Set(builtInPlugins.map(({ id }) => id));
export const builtInPluginIds: ReadonlySet<string> = new Set([...defaultIds, ...optInBuiltIns.map(({ id }) => id)]);

/** Configured built-ins replace their defaults in registration order. */
export function registeredPlugins(additional: readonly Plugin[]): readonly Plugin[] {
  const overrides = new Map(additional.filter(plugin => pluginRegistration(plugin)?.builtIn).map(plugin => [plugin.id, plugin]));
  const builtIns = builtInPlugins.filter(plugin => !additional.includes(plugin)).map(plugin => overrides.get(plugin.id) ?? plugin);
  return [...builtIns, ...additional.filter(plugin => !pluginRegistration(plugin)?.builtIn || !defaultIds.has(plugin.id))];
}
