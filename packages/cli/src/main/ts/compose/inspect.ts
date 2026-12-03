import { resolve } from 'node:path';
import { gitTreeFiles } from '../api/git/git.js';
import type { GitSelection } from '../api/git/git.js';
import type { InventoryObserver } from '../api/git/local.js';
import { readInspectionSource } from '../api/git/inspection-source.js';
import { readLicenseImports } from '../api/import/license-import.js';
import type { LicenseInput } from '@repometry/core/internal/model/license-evidence.js';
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
import { isExcludedDirectory } from '@repometry/core/internal/model/snapshot.js';
import { exclusionMatcher, normalizeExclusions } from '@repometry/core/internal/profile/exclusions.js';
import { executeInspection } from '@repometry/core/internal/usecases/inspect.js';
import { analysisProfile } from '@repometry/core/internal/usecases/analysis/analysis-report.js';
import type { InspectionPorts } from '@repometry/core/internal/usecases/inspect.js';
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

export function inspect(request: InspectRequest): Promise<Report> {
  return inspectWithOptions(request);
}

export async function inspectWithOptions(request: InspectRequest,
  { history, deferSummary = false, recordChurn = true, inventory, progress = silentProgress, threads }: { history?: HistoryCache;
    deferSummary?: boolean; recordChurn?: boolean; inventory?: InventoryObserver; progress?: Progress; threads?: FileThreads } = {}): Promise<Report> {
  const { findingInputs = [], licenseInputs = [], plugins = [], operationCache } = request;
  const languages = history?.languages(plugins, request.parsers) ?? languageRegistry(plugins, request.parsers);
  const fromLockfiles = licenseInputs.length === 0;
  const claims = inspectionFileMatcher(languages, fromLockfiles);
  const { isSource } = languages;
  const supplemental = supplementalLicenseSelection(languages, fromLockfiles);
  const foreignCode = foreignCodeSelection(languages, exclusionMatcher(normalizeExclusions(request.exclude ?? [])));
  const ports: InspectionPorts = {
    readSource: excludes => {
      progress.phase('Reading the files.', 'reading the files');
      return readSource(request, { excludes, isSource, claims, claimLimit: inspectionFileLimit(languages, fromLockfiles),
        history: history?.blobs, supplemental, foreignCode }, deferSummary, inventory, progress);
    },
    ...(!fromLockfiles ? { readLicenseImports: source => readLicenseImports(licenseInputs, source.root) } : {}),
    analyze: async input => withConfiguredPlugins(await analyzeSnapshot(input, languages, operationCache, history, progress, threads), request.plugins ?? []),
    ...(hasCoverageInputs(request) ? { readCoverage: source => readInspectionCoverage(request, source) } : {}),
    ...(findingInputs.length === 0 ? {} : { importFindings: (report, root, excludes) =>
      attachFindings(report, findingInputs, root, request.findingRoot === undefined ? root : resolve(request.findingRoot), excludes) }),
    recordChurn: recordChurn ? (report, root, paths) => attachChurn(report, root, paths.filter(isSource)) : undefined,
  };
  return executeInspection(request, ports);
}

async function readSource(request: InspectRequest, selection: GitSelection, deferSummary: boolean, inventory: InventoryObserver | undefined,
  progress: Progress) {
  const source = await readInspectionSource(request, selection, inventory);
  const store = new LocalReportStore(source.output);
  return { ...source, save: (report: Report) => {
    progress.phase('Saving the inspection.', 'saving');
    return store.save(report, { deferSummary });
  } };
}

export async function attachFindings(report: Report, inputs: readonly FindingInput[], root: string, findingRoot: string,
  excludes: (path: string) => boolean): Promise<Report> {
  const known = report.subject.kind === 'commit'
    ? new Set((await gitTreeFiles(root, report.subject.id)).map(entry => entry.path)) : undefined;
  const isExcluded = (path: string) => path.split('/').slice(0, -1).some(isExcludedDirectory) || excludes(path);
  const imports = await Promise.all(inputs.map(input => importFindings(input, findingRoot, isExcluded, known)));
  const findingImports = imports.map(({ metadata }) => metadata);
  const gaps: Diagnostic[] = findingImports.filter(({ unmapped }) => unmapped > 0).map(({ category, format, unmapped }) => ({
    operation: `findings/${category}/${format}`, state: 'partial', message: `${unmapped} finding locations could not be mapped to the source`,
  }));
  const findings = [...report.findings ?? [], ...imports.flatMap(({ findings }) => findings)];
  // Import provenance identifies the normalized finding set and does not store an analyzer's raw report or host path.
  return { ...report, schema: reportSchema, findings, appliedConfig: { ...report.appliedConfig, findingImports },
    status: gaps.length > 0 ? 'partial' : report.status === 'not-applicable' && findingImports.some(item => item.units > 0)
      ? 'complete' : report.status, diagnostics: [...report.diagnostics, ...gaps] };
}

/** Registry-origin evidence changes only profiles that use the public lookup plugins. */
export function profileForConfiguredPlugins(ids: readonly string[]): string {
  return ids.some(id => id === 'registry' || id === 'advisories') ? 'repository/v6-yarn-registry/v1' : analysisProfile;
}

/** The plugins the config lists, so a later `--skip-saved` can tell an inspection made without one of them. */
function withConfiguredPlugins(report: Report, plugins: readonly Plugin[]): Report {
  if (!plugins.length) return report;
  const configuredPlugins = [...new Set(plugins.map(({ id }) => id))].sort();
  return { ...report, appliedConfig: { ...report.appliedConfig, profile: profileForConfiguredPlugins(configuredPlugins), configuredPlugins } };
}
