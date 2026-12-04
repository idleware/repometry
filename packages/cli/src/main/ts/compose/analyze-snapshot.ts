import type { OperationCacheOptions } from '@repometry/core/internal/engine/operation-cache.js';
import type { Report } from '@repometry/core/internal/model/report.js';
import type { AnalysisInput } from '@repometry/core/internal/usecases/inspect.js';
import { analyzeSnapshot as analyze } from '@repometry/core/internal/usecases/analysis/analyze-snapshot.js';
import type { Progress } from '@repometry/core/internal/model/progress.js';
import type { HistoryCache } from './history-cache.js';
import { startFileThreads } from './file-threads.js';
import type { FileThreads } from './file-threads.js';
import type { LanguageRegistry } from './languages.js';
import { inspectionLicenseMetadata, legacyLockMetadata, lockReportClaims, lockReportData, readProjectManifest } from './built-ins.js';

export { inspectionFileLimit, inspectionFileMatcher } from '@repometry/core/internal/usecases/analysis/phases.js';

const license = { inspectionLicenseMetadata, legacyLockMetadata, lockReportClaims, lockReportData, readProjectManifest };

export function analyzeSnapshot(input: AnalysisInput, languages: LanguageRegistry,
  cache?: OperationCacheOptions, history?: HistoryCache, progress?: Progress, threads?: FileThreads): Promise<Report> {
  return analyze(input, languages, license, { cache, history: history?.analysis, progress,
    startFiles: threads && ((jobs, done) => startFileThreads(threads, jobs, done)) });
}
