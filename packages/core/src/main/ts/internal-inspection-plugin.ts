export {
  type Finding as AuthorFinding, findingResult as authorFindingResult,
  type FindingResult as AuthorFindingResult, codeStructure, type StructuralObservation, writeFindings,
} from './engine/author-contracts.js';
export { type BundledManifest, bundledPlugin, pluginManifestSchema } from './engine/plugin-manifest.js';
export type {
  DataContract, FileClaims, InspectionInputs, MetricDescriptor, Plugin, StructuralRules,
} from './engine/plugin.js';
export { changesInput, type GitChanges, type LineChanges, type LineRange } from './model/changes.js';
export { type Candidate, type CloneSource, cloneSources } from './model/clone-source.js';
export { structureCodeLines } from './model/code-structure.js';
export { type CoverageInput, lcovInput } from './model/coverage-input.js';
export {
  coverageMeasurements, coverageMetricKinds, type CoverageRow,
} from './model/coverage-measurements.js';
export {
  type Dependency, dependencyFacts, dependencyInventory, type DependencySource, dependencySources,
  directFlags, licenseSources, type RawDependencySource, registryOrigins, sourceKinds,
} from './model/dependency-inventory.js';
export { type RegistryLicense, registryLicenses } from './model/dependency-registry.js';
export {
  type DiffCoverage, diffCoverageResult, type DiffCoverageResult, type FileCoverage,
} from './model/diff-coverage.js';
export { normalizeFindingIgnore, partitionFindings } from './model/finding-ignore.js';
export { type Finding, type FindingLocation, findingResult, type FindingResult } from './model/finding.js';
export {
  checkedForeignCode, foreignCode, type ForeignCodeInventory, vendorDirectory,
} from './model/foreign-code.js';
export {
  checkedDependencies, legacyLicenseLockNames, licenseDependencyInventory, type LicenseEvidenceFile,
  licenseFiles, type LicenseImportFormat, licenseImportFormats, licenseLockKind, licenseLockNames,
  maxLicenseLength,
} from './model/license-evidence.js';
export { type Decision, evaluateLicenseExpression, licenseKind } from './model/license-expression.js';
export { spdxFromKnownName, spdxFromPomLicense, spdxLicenses } from './model/license-names.js';
export {
  type FileLineCoverage, type FunctionCallCount, type HitRun, lcovLines, type LineCoverage,
} from './model/line-coverage.js';
export { definitions, type Measurement, measurements } from './model/measurement.js';
export { isRecord, type JsonValue, type PluginData } from './model/plugin-data.js';
export { evidenceDirectory } from './model/project-license-scope.js';
export {
  checkedProjectLicense, isLicenseDocument, isLicenseEvidenceDocument, licenseFileReference,
  projectLicenseDeclaration, projectLicenseFiles, projectLicenseResultId, publicNpmRootWithoutLicense,
  referencedLicense,
} from './model/project-license.js';
export { projectMetadata, type ProjectMetadata, rootManifestPriority } from './model/project-metadata.js';
export type { Report } from './model/report.js';
export { comparePaths, sourceFile } from './model/snapshot.js';
export { lowerBound } from './model/source-lines.js';
export type { SourceLocator } from './model/source-locator.js';
export { isClaimedText, maxClaimedFileBytes, type SourceFile } from './model/source.js';
export { canonicalLicense, catalog, licenseListVersion } from './model/spdx-catalog.js';
export { tomlLicense, tomlLicenseFile } from './model/toml-license.js';
export { readXml } from './model/xml.js';
export type { SourceContext, SourcePlugin, SourceProvider } from './ports/source-provider.js';
export { configuredDuplication, configuredRules } from './profile/maintainability.js';
export { changedDependencyLicenses } from './usecases/review-dependencies.js';
