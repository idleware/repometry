import type { OperationCacheOptions } from '@repometry/core/internal/engine/operation-cache.js';
import type { Report } from '@repometry/core/internal/model/report.js';
import type { AnalysisInput } from '@repometry/core/internal/usecases/inspect.js';
import { collectRepositorySyntax, defaultFilePlan, inspectAfterFiles, inspectFiles, inspectRepositories } from './analysis-steps.js';
import { assembleAnalysisReport } from './analysis-report.js';
import { AnalysisResults } from './analysis-results.js';
import { inspectionFileLimit, selectAnalysisSources } from './phases.js';
import { historyProfile } from './history-cache.js';
import type { HistoryCache } from './history-cache.js';
import type { FileThreads } from './file-threads.js';
import type { LanguageRegistry } from './languages.js';
import { count, silentProgress } from '@repometry/core/internal/model/progress.js';
import type { Progress } from '@repometry/core/internal/model/progress.js';
import { pluginScope } from './plugin-scope.js';
import { inspectionLicenseMetadata, readProjectManifest } from './built-ins.js';

export { inspectionFileLimit, inspectionFileMatcher } from './phases.js';

export async function analyzeSnapshot(input: AnalysisInput, languages: LanguageRegistry,
  cache?: OperationCacheOptions, history?: HistoryCache, progress: Progress = silentProgress, threads?: FileThreads): Promise<Report> {
  const sources = selectAnalysisSources(input.snapshot, input.coverage !== undefined, languages, input.licenseImport);
  const reusable = history?.begin(input.snapshot, historyProfile(input, sources, cache?.configurationDigest));
  const reportPlugins = sources.plugins.map(plugin => inspectionLicenseMetadata(plugin, sources.projectLicenseInputs.length > 0));
  const results = new AnalysisResults(reportPlugins, input.snapshot.oversizedClaims ?? [], inspectionFileLimit(languages, input.licenseImport === undefined));
  for (const skipped of input.licenseImport?.skipped ?? []) {
    results.diagnostics.push({ ...skipped, operation: 'legal/import', state: 'partial' });
  }
  const defaults = languages.plugins.some(pluginScope) ? [] : defaultFilePlan(sources);
  for (const task of defaults) results.remember(task);

  progress.phase(`Inspecting ${count(sources.sources.length)} files.`);
  const batchFacts = await collectRepositorySyntax(sources, results, cache, reusable);
  const parsed = await inspectFiles(sources, batchFacts, results, cache, reusable, progress, threads);
  progress.phase('Running repository checks.');
  await inspectRepositories(sources, results, cache);
  progress.phase(`Comparing ${count(parsed.length)} parsed files for duplication.`);
  await inspectAfterFiles(input, sources, parsed, results, cache);

  const project = await readProjectManifest(input.snapshot.projectManifests ?? []);
  const report = assembleAnalysisReport(input, sources, results);
  return project === undefined ? report : { ...report, project };
}
