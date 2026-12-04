import { resolve } from 'node:path';
import { gitTreeFiles } from '../api/git/git.js';
import type { GitSelection } from '../api/git/git.js';
import type { InventoryObserver } from '../api/git/local.js';
import { readInspectionSource } from '../api/git/inspection-source.js';
import { readLicenseImports } from '../api/import/license-import.js';
import type { ImportedLicenseEvidence, LicenseInput } from '@repometry/core/internal/model/license-evidence.js';
import { importFindings } from '../api/import/finding-import.js';
import { hasCoverageInputs } from '../api/import/lcov-files.js';
import { readInspectionCoverage } from './inspection-coverage.js';
import type { CoverageInputs } from '../api/import/lcov-files.js';
import type { OperationCacheOptions } from '@repometry/core/internal/engine/operation-cache.js';
import type { Plugin } from '@repometry/core/internal/engine/plugin.js';
import type { FindingIgnoreRule } from '@repometry/core/internal/model/finding-ignore.js';
import { reportSchema } from '@repometry/core/internal/model/report.js';
import type { Diagnostic, Report } from '@repometry/core/internal/model/report.js';
import type { FindingInput } from '@repometry/core/internal/model/scanner-import.js';
import { lcovLines } from '@repometry/core/internal/model/line-coverage.js';
import { scopedMatcher } from '@repometry/core/internal/usecases/analysis/plugin-scope.js';
import { isExcludedDirectory } from '@repometry/core/internal/model/snapshot.js';
import { coverageIgnore, recordIgnoreRules } from '@repometry/core/internal/profile/ignore.js';
import { exclusionMatcher, normalizeExclusions, sourceExclusionMatcher } from '@repometry/core/internal/profile/exclusions.js';
import { executeInspection } from '@repometry/core/internal/usecases/inspect.js';
import { analysisProfile } from '@repometry/core/internal/usecases/analysis/analysis-report.js';
import type { InspectionPorts } from '@repometry/core/internal/usecases/inspect.js';
import { readReport } from '@repometry/report/internal/json/validation/report.js';
import { LocalReportStore } from '@repometry/report/internal/json/store/local-store.js';
import { analyzeSnapshot, inspectionFileLimit, inspectionFileMatcher } from './analyze-snapshot.js';
import { attachChurn } from './attach-churn.js';
import type { HistoryCache } from './history-cache.js';
import { silentProgress } from '@repometry/core/internal/model/progress.js';
import type { Progress } from '@repometry/core/internal/model/progress.js';
import type { FileThreads } from './file-threads.js';
import { languageRegistry } from './languages.js';
import { foreignCodeSelection, supplementalLicenseSelection } from '@repometry/core/internal/usecases/analysis/phases.js';
import type { ParserOrder } from '@repometry/core/internal/usecases/analysis/parser-order.js';
import { carrySavedImports, retainScannerEvidence, selectLicenseEvidence } from './saved-imports.js';
import type { SavedImports } from './saved-imports.js';

export interface InspectRequest extends CoverageInputs {
  readonly directory: string;
  readonly output: string;
  readonly source: { readonly workingTree: true } | { readonly revision: string };
  readonly exclude?: readonly string[];
  readonly licenseInputs?: readonly LicenseInput[];
  readonly findingInputs?: readonly FindingInput[];
  readonly findingRoot?: string;
  readonly ignore?: readonly FindingIgnoreRule[];
  /** Trusted in-process plugins. */
  readonly plugins?: readonly Plugin[];
  readonly parsers?: ParserOrder;
  readonly operationCache?: OperationCacheOptions;
}

interface InspectionExecution {
  readonly history?: HistoryCache;
  readonly deferSummary?: boolean;
  /** Whether the report goes to the store in `output`. Without it the report is only checked. */
  readonly save?: boolean;
  readonly recordChurn?: boolean;
  readonly inventory?: InventoryObserver;
  readonly progress?: Progress;
  readonly threads?: FileThreads;
  readonly inspectionKey?: string;
  readonly importKey?: string;
  readonly carried?: SavedImports;
  readonly readImportBytes?: (path: string) => Promise<Buffer>;
  readonly licenseEvidence?: ImportedLicenseEvidence;
}

export function inspect(request: InspectRequest): Promise<Report> {
  return inspectWithOptions(request);
}

export async function inspectWithOptions(request: InspectRequest,
  { history, deferSummary = false, save = true, recordChurn = true, inventory, progress = silentProgress, threads,
    inspectionKey, importKey, carried, readImportBytes, licenseEvidence }: InspectionExecution = {}): Promise<Report> {
  const { findingInputs = [], licenseInputs = [], plugins = [], operationCache } = request;
  const languages = history?.languages(plugins, request.parsers) ?? languageRegistry(plugins, request.parsers);
  const customExclusions = normalizeExclusions(request.exclude ?? []);
  const fromLockfiles = licenseInputs.length === 0 && carried?.license === undefined;
  const claims = inspectionFileMatcher(languages, fromLockfiles);
  const { isSource } = languages;
  const supplemental = supplementalLicenseSelection(languages, fromLockfiles);
  const foreignCode = foreignCodeSelection(languages, exclusionMatcher(customExclusions));
  const ports: InspectionPorts = {
    readSource: excludes => {
      progress.phase('Reading the files.', 'reading the files');
      return readSource(request, { excludes, isSource, claims, claimLimit: inspectionFileLimit(languages, fromLockfiles),
        history: history?.blobs, supplemental, foreignCode }, save, deferSummary, inventory, progress);
    },
    ...(!fromLockfiles ? { readLicenseImports: async source =>
      selectLicenseEvidence(carried?.license, sourceExclusionMatcher(customExclusions)) ?? licenseEvidence
      ?? readLicenseImports(licenseInputs, source.root) } : {}),
    analyze: async input => {
      const report = withConfiguredPlugins(await analyzeSnapshot(input, languages, operationCache, history, progress, threads), plugins);
      return inspectionKey === undefined ? report : { ...report, appliedConfig: { ...report.appliedConfig, inspectionKey,
        ...(importKey === undefined ? {} : { importKey }) } };
    },
    ...(hasCoverageInputs(request) ? { readCoverage: source => readInspectionCoverage(request, source, readImportBytes) } : {}),
    ...(findingInputs.length === 0 ? {} : { importFindings: (report, root, excludes) =>
      attachFindings(report, findingInputs, root, request.findingRoot === undefined ? root : resolve(request.findingRoot), excludes, readImportBytes) }),
    ...(carried === undefined ? {} : { carryImports: (report, snapshot, excludes) => {
      const ignores = coverageIgnore(recordIgnoreRules(request.ignore ?? []));
      const provider = languages.plugins.find(plugin => plugin.operations.some(({ output }) => output.id === lcovLines.id));
      const coveragePath = provider === undefined ? isSource : scopedMatcher(provider, isSource);
      const measured = new Set(snapshot.files.map(({ path }) => path).filter(path => isSource(path) && coveragePath(path)));
      return carrySavedImports(report, carried, excludes, path => measured.has(path) && !excludes(path) && !ignores?.(path));
    } }),
    recordChurn: recordChurn ? (report, root, paths) => attachChurn(report, root, paths.filter(isSource)) : undefined,
  };
  return executeInspection(request, ports);
}

async function readSource(request: InspectRequest, selection: GitSelection, save: boolean, deferSummary: boolean, inventory: InventoryObserver | undefined,
  progress: Progress) {
  const source = await readInspectionSource(request, selection, inventory);
  if (!save) return { ...source, save: async (report: Report) => { readReport(report); } };
  const store = new LocalReportStore(source.output);
  return { ...source, save: (report: Report) => {
    progress.phase('Saving the inspection.', 'saving');
    return store.save(report, { deferSummary });
  } };
}

export async function attachFindings(report: Report, inputs: readonly FindingInput[], root: string, findingRoot: string,
  excludes: (path: string) => boolean, readBytes?: (path: string) => Promise<Buffer>): Promise<Report> {
  const known = report.subject.kind === 'commit'
    ? new Set((await gitTreeFiles(root, report.subject.id)).map(entry => entry.path)) : undefined;
  const isExcluded = (path: string) => path.split('/').slice(0, -1).some(isExcludedDirectory) || excludes(path);
  const imports = await Promise.all(inputs.map(input => importFindings(input, findingRoot, isExcluded, known, readBytes)));
  const findingImports = imports.map(({ metadata }) => metadata);
  const gaps: Diagnostic[] = findingImports.filter(({ unmapped }) => unmapped > 0).map(({ category, format, unmapped }) => ({
    operation: `findings/${category}/${format}`, state: 'partial', message: `${unmapped} finding locations could not be mapped to the source`,
  }));
  const findings = [...report.findings ?? [], ...imports.flatMap(({ findings }) => findings)];
  // Import provenance identifies the normalized finding set and does not store an analyzer's raw report or host path.
  return { ...retainScannerEvidence(report, imports.map(({ evidence }) => ({ ...evidence, metadata: { ...evidence.metadata } }))), schema: reportSchema, findings, appliedConfig: { ...report.appliedConfig, findingImports },
    status: gaps.length > 0 ? 'partial' : report.status === 'not-applicable' && findingImports.some(item => item.units > 0)
      ? 'complete' : report.status, diagnostics: [...report.diagnostics, ...gaps] };
}

/** Registry-origin evidence changes only profiles that use the public lookup plugins. */
export function profileForConfiguredPlugins(ids: readonly string[]): string {
  return ids.some(id => id === 'registry' || id === 'advisories') ? 'repository/v6-yarn-registry/v1' : analysisProfile;
}

/** Records the configured plugins even when the revision has no files they can inspect. */
function withConfiguredPlugins(report: Report, plugins: readonly Plugin[]): Report {
  if (!plugins.length) return report;
  const configuredPlugins = [...new Set(plugins.map(({ id }) => id))].sort();
  return { ...report, appliedConfig: { ...report.appliedConfig, profile: profileForConfiguredPlugins(configuredPlugins), configuredPlugins } };
}
