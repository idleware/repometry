import { structureMeasures } from '@repometry/core/internal/model/code-structure.js';
import { fileTypeId } from '@repometry/core/internal/model/file-types.js';
import { comparePaths, textLineCount } from '@repometry/core/internal/model/snapshot.js';
import type { SourceSnapshot } from '@repometry/core/internal/model/source.js';
import type { AnalysisResults } from './analysis-results.js';
import type { AnalysisSources } from './phases.js';

export function reportInventory(snapshot: SourceSnapshot, sources: AnalysisSources, results: AnalysisResults) {
  const inventory = new Map((snapshot.inventory ?? []).map(({ path, lines, bytes }) => [path, { lines, bytes }]));
  for (const { path, bytes } of [...snapshot.files, ...sources.projectLicenseInputs]) {
    if (!inventory.has(path)) inventory.set(path, { lines: textLineCount(bytes), bytes: bytes.length });
  }
  return [...inventory].sort(([left], [right]) => comparePaths(left, right)).map(([path, { lines, bytes }]) => {
    const provider = sources.providersByPath.get(path);
    const unmeasured = sources.unavailableFiles.has(path) ? structureMeasures : results.unmeasured.get(path);
    return { path, lines, ...(bytes === undefined ? {} : { bytes }), language: provider?.language(path) ?? fileTypeId(path),
      analysed: results.parsed.has(path) || results.inspected.has(path), ...(provider === undefined ? {} : { provider: provider.key }),
      ...(unmeasured === undefined ? {} : { unmeasured }) };
  });
}
