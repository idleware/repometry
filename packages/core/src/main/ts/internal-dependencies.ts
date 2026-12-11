export { cacheRoot } from './model/cache-root.js';
export {
  advisoryDate, advisoryId, advisoryLabel, advisoryLevel, dependencyAdvisories, dependencyAdvisoryRecords, dependencyPackageUrl, osvSource, safeUrl,
} from './model/dependency-advisory.js';
export type {
  AdvisoryLevel, AdvisoryLink, AdvisoryRecord, AdvisoryReference, AdvisoryResult, AffectedPackage, Score,
} from './model/dependency-advisory.js';
export { dependencySources } from './model/dependency-inventory.js';
export type { Dependency, DependencySource } from './model/dependency-inventory.js';
export {
  dependencyRegistry, dependencyRegistryRecords, isNuGetConfig, isRegistryDate, isRegistryEcosystem, isRegistryMetadata, isRegistryRecord, maxRegistryAuthors, maxRegistryText, registryLicenses, registryRecordPath,
} from './model/dependency-registry.js';
export type { RegistryEcosystem, RegistryLicense, RegistryMetadata, RegistryRecord, RegistrySummary } from './model/dependency-registry.js';
export { licenseFiles } from './model/license-evidence.js';
export type { LicenseEvidenceFile } from './model/license-evidence.js';
export { spdxFromKnownName, spdxLicenses } from './model/license-names.js';
export { networkBase, repometryUserAgent } from './model/network-client.js';
export { osvPackageUrl, packageUrl, versionedPackageUrl } from './model/package-url.js';
export { readXml } from './model/xml.js';
