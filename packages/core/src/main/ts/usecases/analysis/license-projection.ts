import type { FileClaims, Plugin } from '../../engine/plugin.js';
import type { LicenseEvidenceFile } from '../../model/license-evidence.js';
import type { PluginData } from '../../model/plugin-data.js';
import type { ProjectMetadata } from '../../model/project-metadata.js';
import type { SourceFile } from '../../model/source.js';

/** The host's license report metadata, alongside the operations that collect evidence. */
export interface LicenseReportProjection {
  inspectionLicenseMetadata(plugin: Plugin, hasProjectLicense: boolean): Plugin;
  legacyLockMetadata(data: PluginData | undefined, sources: readonly LicenseEvidenceFile[]): boolean;
  lockReportClaims(plugin: Plugin, legacy: boolean): FileClaims | undefined;
  lockReportData(data: PluginData | undefined): PluginData | undefined;
  readProjectManifest(files: readonly SourceFile[]): Promise<ProjectMetadata | undefined>;
}
