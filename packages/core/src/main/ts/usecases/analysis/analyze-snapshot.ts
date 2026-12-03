import type { OperationCacheOptions } from '../../engine/operation-cache.js';
import { maxSourceBytes } from '../../model/source.js';
import type { Report } from '../../model/report.js';
import type { AnalysisInput } from '../inspect.js';
import { collectRepositorySyntax, defaultFilePlan, inspectAfterFiles, inspectFiles, inspectRepositories } from './analysis-steps.js';
import { assembleAnalysisReport } from './analysis-report.js';
import { AnalysisResults } from './analysis-results.js';
import { inspectionFileLimit, selectAnalysisSources } from './phases.js';
import { historyProfile } from './history-cache.js';
import type { AnalysisHistory } from './history-cache.js';
import type { StartFiles } from './file-execution.js';
import type { AnalysisLanguages } from './languages.js';
import { count, silentProgress } from '../../model/progress.js';
import type { Progress } from '../../model/progress.js';
import { pluginScope } from './plugin-scope.js';
import type { LicenseReportProjection } from './license-projection.js';

interface AnalysisOptions {
  readonly cache?: OperationCacheOptions;
  readonly history?: AnalysisHistory;
  readonly progress?: Progress;
  readonly startFiles?: StartFiles;
}

export async function analyzeSnapshot(input: AnalysisInput, languages: AnalysisLanguages, license: LicenseReportProjection,
  { cache, history, progress = silentProgress, startFiles }: AnalysisOptions = {}): Promise<Report> {
  const sources = selectAnalysisSources(input.snapshot, input.coverage !== undefined, languages, input.licenseImport);
  const reusable = history?.begin(input.snapshot, historyProfile(input, sources, cache?.configurationDigest));
  const reportPlugins = sources.plugins.map(plugin => license.inspectionLicenseMetadata(plugin, sources.projectLicenseInputs.length > 0));
  const results = new AnalysisResults(reportPlugins, input.snapshot.oversizedClaims ?? [], inspectionFileLimit(languages, input.licenseImport === undefined));
  for (const path of input.snapshot.oversizedSources ?? []) {
    results.diagnostics.push({ operation: 'source/read', state: 'partial', path,
      message: `Source inspection skipped a file larger than ${maxSourceBytes / 1048576} MiB` });
  }
  for (const skipped of input.licenseImport?.skipped ?? []) {
    results.diagnostics.push({ ...skipped, operation: 'legal/import', state: 'partial' });
  }
  const defaults = languages.plugins.some(pluginScope) ? [] : defaultFilePlan(sources);
  for (const task of defaults) results.remember(task);

  progress.phase(`Inspecting ${count(sources.sources.length)} files.`, 'inspecting');
  const batchFacts = await collectRepositorySyntax(sources, results, cache, reusable);
  const parsed = await inspectFiles(sources, batchFacts, results, cache, reusable, progress, startFiles);
  progress.phase('Running repository checks.', 'checking the repository');
  await inspectRepositories(sources, results, cache);
  progress.phase(`Comparing ${count(parsed.length)} parsed files for duplication.`, 'comparing duplicates');
  await inspectAfterFiles(input, sources, parsed, results, cache);

  const project = await license.readProjectManifest(input.snapshot.projectManifests ?? []);
  const report = assembleAnalysisReport(input, sources, results, license);
  return project === undefined ? report : { ...report, project };
}
