import type { JsonValue } from '@repometry/core/internal/model/plugin-data.js';
import { licenses, rejectRemovedLicenseOptions } from '@repometry/inspections/internal/legal/licenses.js';
import { notices } from '@repometry/inspections/internal/legal/notices.js';
import type { Plugin } from '@repometry/core/internal/engine/plugin.js';
import { bundledPlugin } from '@repometry/core/internal/engine/plugin-manifest.js';
import { createCoverage } from '@repometry/inspections/internal/coverage/coverage.js';
import { diffCoverage } from '@repometry/inspections/internal/coverage/diff-coverage.js';
import { duplication } from '@repometry/inspections/internal/duplication/duplication.js';
import { maintainability } from '@repometry/inspections/internal/maintainability/maintainability.js';
import { actionsSecurity } from '@repometry/inspections/internal/security/actions-security.js';
import { dockerfile } from '@repometry/inspections/internal/security/dockerfile.js';
import { npmSupplyChain } from '@repometry/inspections/internal/security/npm-supply-chain.js';
import { secrets } from '@repometry/inspections/internal/security/secrets.js';
import { githubSource, gitlabSource, localSource } from '@repometry/inspections/internal/source/forges.js';
import { structure } from '@repometry/inspections/internal/structure/structure.js';
import reportSchema from '@repometry/report/internal/schemas/report-v2.schema.json' with { type: 'json' };

const { lcovLines, lcovLineRanges, lcovHitRuns, lcovFunctionCalls } = reportSchema.$defs;
export const coverage = createCoverage({ ...lcovLines, $defs: { lcovLineRanges, lcovHitRuns, lcovFunctionCalls } });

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
export { inspectionLicenseMetadata, withRegistryLicenses } from '@repometry/inspections/internal/legal/licenses.js';
export { readProjectManifest } from '@repometry/inspections/internal/legal/project-manifest.js';
export { withLicenseChanges } from '@repometry/inspections/internal/legal/review-license.js';
export { legacyLockMetadata, lockReportClaims, lockReportData } from '@repometry/inspections/internal/legal/lock-report-metadata.js';
