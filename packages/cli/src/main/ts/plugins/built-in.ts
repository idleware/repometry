import type { JsonValue } from '@repometry/core/internal/model/plugin-data.js';
import { licenses, rejectRemovedLicenseOptions } from './legal/licenses.js';
import { notices } from './legal/notices.js';
import type { Plugin } from '@repometry/core/internal/engine/plugin.js';
import { bundledPlugin } from '@repometry/core/internal/engine/plugin-manifest.js';
import { coverage } from './coverage/coverage.js';
import { diffCoverage } from './coverage/diff-coverage.js';
import { duplication } from './duplication/duplication.js';
import { maintainability } from './maintainability/maintainability.js';
import { actionsSecurity } from './security/actions-security.js';
import { dockerfile } from './security/dockerfile.js';
import { npmSupplyChain } from './security/npm-supply-chain.js';
import { secrets } from './security/secrets.js';
import { githubSource, gitlabSource, localSource } from './source/forges.js';
import { structure } from './structure/structure.js';

// The review path uses the importer kind, which is also part of existing inspection profiles.
const licensePlugin = licenses();
export const builtInOptionChecks = new Map([[licensePlugin.id, rejectRemovedLicenseOptions]]);
export const builtInConfigurations = new Map<string, (options: JsonValue) => Plugin>([[licensePlugin.id, licenses]]);

const lcov: Plugin = { ...bundledPlugin(coverage), kinds: ['coverage', 'import'] };

/** The built-in plugins in run order. They include no language: distributions bundle language plugins. */
export const builtInPlugins: readonly Plugin[] = [bundledPlugin(structure), maintainability, duplication, lcov, bundledPlugin(diffCoverage),
  secrets, actionsSecurity, npmSupplyChain, dockerfile, licensePlugin, notices, githubSource, gitlabSource, localSource];
/**
 * The JavaScript plugins were built in. Wherever they come from, they run before the plugin they used to precede, so
 * reports and inspection profiles keep their plugin order.
 */
export const formerBuiltInPlaces: ReadonlyMap<string, string> = new Map([['babel-syntax', 'structure'], ['js-security', 'actions-security']]);
export { inspectionLicenseMetadata, withRegistryLicenses } from './legal/licenses.js';
export { readProjectManifest } from './legal/project-manifest.js';
export { withLicenseChanges } from './legal/review-license.js';
export { legacyLockMetadata, lockReportClaims, lockReportData } from './legal/lock-report-metadata.js';
