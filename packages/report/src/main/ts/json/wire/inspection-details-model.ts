import type { Report } from '@repometry/core/internal/model/report.js';
import type { FileMetricsReport } from './file-metrics-model.js';
import type { InspectionContext } from './inspection-context-model.js';
import type { ComplexFunction } from './public-history-model.js';
import type { ComponentMetrics } from './component-model.js';
import type { DependencySource, Dependency, DependencyFact, dependencyFacts as domainFacts } from '@repometry/core/internal/model/dependency-inventory.js';
import type { LicenseKind, LicenseInputSummary } from '@repometry/core/internal/model/license-evidence.js';
import type { LineCoverage } from '@repometry/core/internal/model/line-coverage.js';
import type { RootProjectLicense } from '@repometry/core/internal/model/project-license-scope.js';
import type { ProjectMetadata } from '@repometry/core/internal/model/project-metadata.js';

export type { DependencyFact };

export interface InspectionDetails {
  readonly project?: Partial<ProjectMetadata> & RootProjectLicense;
  readonly metrics: FileMetricsReport;
  readonly functions: readonly ComplexFunction[];
  readonly diagnostics: Report['diagnostics'];
  readonly findings?: Report['findings'];
  readonly licenseInputs?: readonly LicenseInputSummary[];
  readonly dependencyAsset?: string;
  readonly components?: readonly ComponentMetrics[];
  readonly lineCoverage?: LineCoverage;
  /**
   * The colour band limits the profile sets for the metrics with a meaningful scale: four ascending upper bounds
   * (three for duplication, whose first band is zero). Absent, the viewer uses its defaults.
   */
  readonly bands?: Readonly<Partial<Record<'complexity' | 'missedLines' | 'duplication', readonly number[]>>>;
  /** The profile the inspection applied, as the Profile page shows it. Local and private views only. */
  readonly profile?: ProfileSettings;
}

/** What the inspection read and how it scored it: a projection of the report's applied configuration. */
export interface ProfileSettings {
  readonly id: string | null;
  readonly languages?: readonly ProfileLanguage[];
  readonly excludedPaths: readonly string[];
  readonly excludedDirectories: readonly string[];
  /** Every check the profile applies, each named with the plugin that runs it. */
  readonly rules: readonly { readonly plugin: string; readonly rule: string; readonly limit: number; readonly minutesPerExcess: number }[];
  readonly ruleCatalog?: readonly ProfileRule[];
  readonly duplication: { readonly minCodeLines: number; readonly minNodes: number; readonly minutesPerRepeatedLine: number } | null;
  readonly debtModel: { readonly name: string; readonly scale: number; readonly exponent: number; readonly minutesPerPersonMonth: number } | null;
  readonly churn: { readonly lookbackDays: number; readonly maxCommits: number } | null;
  readonly ignore: readonly { readonly tool?: string; readonly rule?: string; readonly path?: string; readonly reason?: string }[];
  readonly analyzers: readonly { readonly id: string; readonly version: string; readonly tools: Readonly<Record<string, string>> }[];
}

export interface ProfileLanguage {
  readonly plugin: string;
  readonly id: string;
  readonly label: string;
  readonly extensions: readonly string[];
  readonly globs: readonly string[];
  readonly unavailableReason?: string;
}

export interface ProfileRule {
  readonly source: string;
  readonly kind: 'check' | 'scanner';
  readonly rule: string;
  readonly title?: string;
  readonly category: string;
  readonly limit?: number;
  readonly minutesPerExcess?: number;
  readonly level?: string;
  readonly help?: string;
}

export interface InspectionAsset {
  readonly schema: 'urn:repometry:schema:viewer-inspection:1';
  readonly sha: string;
  readonly context?: InspectionContext;
  readonly inspection: InspectionDetails;
}

export const dependenciesSchema = 'urn:repometry:schema:viewer-dependencies:2';
export const localLicensesDependenciesSchema = 'urn:repometry:schema:viewer-dependencies:3';

export function dependencyAssetSchema(inputs: DependencyAsset['inputs']): DependencyAsset['schema'] {
  return inputs.some(({ packages }) => packages.some(({ licenseSource }) =>
    licenseSource !== undefined && licenseSource !== 'go-module-cache'))
    ? localLicensesDependenciesSchema : dependenciesSchema;
}
export const dependencyFacts = ['direct', 'integrity', 'installScripts', 'deprecated', 'edges', 'license'] as const satisfies typeof domainFacts;

export interface DependencyPackage extends Omit<Dependency, 'source' | 'direct' | 'integrity'> {
  readonly licenseKind: LicenseKind;
  readonly direct?: boolean;
  readonly source?: 'registry' | 'git' | 'url' | 'file' | 'workspace';
  readonly advisories?: readonly number[];
}

export interface DependencyAdvisory {
  readonly id: string;
  readonly alias?: string;
  readonly level: 'critical' | 'high' | 'medium' | 'low' | 'unknown';
  /** CVSS base score from 0 to 10, one decimal; absent when the advisory gives no vector Repometry can score. */
  readonly cvss?: number;
  readonly fixed: readonly string[];
  readonly summary: string;
  readonly url: string;
}

export interface DependencyAsset {
  readonly schema: typeof dependenciesSchema | typeof localLicensesDependenciesSchema;
  readonly advisories?: readonly DependencyAdvisory[];
  readonly inputs: readonly (Omit<DependencySource, 'packages'> & {
    readonly ecosystem: string;
    readonly facts: readonly DependencyFact[];
    readonly packages: readonly DependencyPackage[];
  })[];
}
