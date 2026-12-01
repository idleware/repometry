import { codeStructure, codeStructures } from '@repometry/core/internal/model/code-structure.js';
import type { LanguageRegistry } from './languages.js';
import type { ParserPlugin } from './parser-order.js';
import { pluginRegistration } from './registered-plugin.js';
import { pluginScope } from './plugin-scope.js';
import { checkedDependencies } from '@repometry/core/internal/model/license-evidence.js';
import { checkedForeignCode } from '@repometry/core/internal/model/foreign-code.js';
import { checkedProjectLicense } from '@repometry/core/internal/model/project-license.js';
import { definitions } from '@repometry/core/internal/model/measurement.js';
import { debtModel } from '@repometry/core/internal/model/quality-summary.js';
import { reportSchema } from '@repometry/core/internal/model/report.js';
import type { Report } from '@repometry/core/internal/model/report.js';
import { digest, sourceDirectoriesExcluded } from '@repometry/core/internal/model/snapshot.js';
import { reportInventory } from './analysis-inventory.js';
import { defaultSourceExclusions, generatedSourcePolicy } from '@repometry/core/internal/profile/exclusions.js';
import { duplicationSettings, structuralRules } from '@repometry/core/internal/profile/maintainability.js';
import type { AnalysisInput } from '@repometry/core/internal/usecases/inspect.js';
import type { AnalysisResults } from './analysis-results.js';
import type { AnalysisSources } from './phases.js';
import { legacyLockMetadata, lockReportClaims, lockReportData } from './built-ins.js';
import { fileTypeId } from '@repometry/core/internal/model/file-types.js';
import { dependencyAdvisories, reportAdvisories } from '@repometry/core/internal/model/dependency-advisory.js';

// v5: testdata folders are excluded, and grades and totals cover the files that parse.
// v6: Yarn, pnpm, Bun and Deno lockfiles list their packages, and test fixture folders are excluded.
export const analysisProfile = 'repository/v6';

const measurementDefinitions = {
  [definitions.lines]: 'Physical lines including blank lines and comments. A final line terminator does not add a line.',
  [definitions.functions]: 'Functions, methods and function literals recognized by the language provider, including nested functions.',
  [definitions.complexity]: 'One plus decision points in the function body. The language provider defines its decision rules and column units. Nested functions are measured separately.',
  [definitions.coverage]: 'Distinct covered lines divided by the distinct lines listed in LCOV DA records, filtered to code where classifications are available. Hit counts are summed across records. A zero denominator has no ratio.',
  [definitions.codeLines]: 'Nonblank physical lines after removing comment spans and the interpreter directive. A line containing both code and a comment counts as code.',
  [definitions.comments]: 'Physical lines containing only a comment or interpreter directive.',
  [definitions.classes]: 'Class declarations and expressions recognized by the language provider.',
  [definitions.cognitiveComplexity]: 'Flow breaks plus nesting weight and logical operator sequences. Nested functions are measured separately. File complexity sums functions and module-level flow breaks.',
  [definitions.duplicatedLines]: 'Distinct code lines inside repeated Babel syntax subtrees, including original and repeated occurrences. Identifier and literal spellings are ignored for similar-code matches.',
};

export function assembleAnalysisReport(input: AnalysisInput, sources: AnalysisSources, results: AnalysisResults): Report {
  const data = results.pluginData();
  const legacyLocks = legacyLockMetadata(data, sources.licenseInputs);
  const pluginData = legacyLocks ? lockReportData(data) : data;
  const { snapshot } = input;
  const selected = new Set([...sources.providersByPath.values()].map(provider => provider.plugin.id));
  const selectors = sources.languages.reportSelection(selected);
  const fileCount = sources.sourceFiles.length + sources.unavailableFiles.size;
  return {
    schema: reportSchema,
    subject: snapshot.subject,
    generatedAt: new Date().toISOString(),
    appliedConfig: appliedConfiguration(input, sources, results, selectors, legacyLocks,
      reportAdvisories(pluginData?.products)?.state === 'checked'),
    definitions: { ...Object.fromEntries((pluginData?.metrics ?? []).map(metric => [metric.id, metric.description ?? metric.label])),
      ...measurementDefinitions },
    scope: { files: fileCount, parsed: results.parsed.size,
      ...(results.recovered.size ? { recovered: results.recovered.size } : {}) },
    status: inspectionStatus(fileCount > 0 || results.measurements.some(({ definition }) => definition === checkedDependencies || definition === checkedProjectLicense || definition === checkedForeignCode), results),
    ...(sources.dependencyInventoryEmpty ? { dependencyInventoryEmpty: true as const } : {}),
    measurements: results.measurements,
    diagnostics: results.diagnostics,
    findings: results.findings,
    ...(results.ignoredFindings.length ? { ignoredFindings: results.ignoredFindings } : {}),
    ...(results.ruleSkips.length === 0 ? {} : { ruleSkips: results.ruleSkips }),
    ...(pluginData === undefined ? {} : { pluginData: { ...pluginData, languages: selectors.catalog,
      inventory: reportInventory(snapshot, sources, results) } }),
  };
}

function appliedConfiguration({ snapshot, excludedOutput, excludedPaths = [], coverage, licenseImport }: AnalysisInput,
  sources: AnalysisSources, results: AnalysisResults, selectors: ReturnType<LanguageRegistry['reportSelection']>,
  legacyLocks: boolean, checkedAdvisories: boolean): Report['appliedConfig'] {
  const { languages, plugins, providersByPath } = sources;
  const advisoryProducers = new Set(plugins.filter(plugin => plugin.produces.some(product => product.contract === dependencyAdvisories.id))
    .map(({ id }) => id));
  const securityScanners = results.securityScanners(plugins).filter(({ name }) => checkedAdvisories || !advisoryProducers.has(name));
  const active = new Set(plugins.map(plugin => plugin.id));
  const parsed = languagesForPaths(results.parsed, providersByPath);
  const provenance = languages.plugins.flatMap(plugin => {
    if (plugin.unavailableReason !== undefined && pluginRegistration(plugin)) return [pluginProvenance(plugin)];
    if (!plugin.kinds.includes('language')) return active.has(plugin.id) ? [pluginProvenance(plugin, legacyLocks)] : [];
    const used = parsed.get(plugin.id);
    const ranOther = plugin.operations.some(({ id, output }) => output.id !== codeStructure.id && output.id !== codeStructures.id
      && results.ran.has(plugin.id + '/' + id));
    if (!used && !ranOther) return [];
    return [pluginProvenance(languages.describe(plugin))];
  });
  const defaultParser = languages.providers[0]?.plugin;
  return {
    profile: analysisProfile, mode: snapshot.subject.kind,
    source: { extensions: selectors.extensions, ...(selectors.globs.length ? { globs: selectors.globs } : {}),
      excludedDirectories: sourceDirectoriesExcluded, excludedOutput, excludedPaths,
      defaultExclusions: defaultSourceExclusions, generatedSourcePolicy, generatedExcluded: snapshot.generatedExcluded ?? [] },
    ...(licenseImport === undefined ? {} : { licenseImports: licenseImport.formats }),
    parser: defaultParser && parsed.has(defaultParser.id) ? defaultParser.settings : undefined,
    maintainability: { structuralRules, duplication: duplicationSettings, debtModel, remediation: 'nonoverlapping-complexity/v1' },
    coverage: coverage === undefined ? null : { inputDigest: digest(coverage.text), pathBase: coverage.sourceRoot,
      merge: 'any-hit', hitCounts: 'sum',
      lines: [...results.unmeasured.values()].some(measures => measures.includes('codeLines')) ? 'code-when-classified' : 'code-only' },
    ...(securityScanners.length ? { securityScanners } : {}),
    plugins: provenance,
    operations: inspectionOperations(sources, results.operationRecords()),
  };
}

function inspectionOperations({ languages, providersByPath }: AnalysisSources, operations: ReturnType<AnalysisResults['operationRecords']>) {
  const present = languagesForPaths(providersByPath.keys(), providersByPath);
  const parsers = new Map(languages.providers.map(provider => [provider.key, provider]));
  return operations.map(row => {
    const parser = parsers.get(row.key);
    if (!parser) return row;
    const { implementation: _all, ...operation } = row;
    const implementation = parser.implementationFor(present.get(parser.plugin.id) ?? new Set());
    return implementation === undefined ? operation : { ...operation, implementation };
  });
}

function languagesForPaths(paths: Iterable<string>, providersByPath: AnalysisSources['providersByPath']) {
  const parsed = new Map<string, Set<string>>();
  for (const path of paths) {
    const provider = providersByPath.get(path);
    if (!provider) continue;
    const { id } = provider.plugin;
    const used = parsed.get(id) ?? new Set<string>();
    used.add(provider.language(path) ?? fileTypeId(path));
    parsed.set(id, used);
  }
  return parsed;
}

function pluginProvenance(plugin: ParserPlugin, legacyLocks = false) {
  const { id, version, api, tools, kinds, settings, providesLanguages, unavailableReason } = plugin;
  const claims = lockReportClaims(plugin, legacyLocks);
  const image = pluginRegistration(plugin)?.image;
  return { id, version, api, tools: tools ?? {}, kinds, ...pluginScope(plugin),
    ...(image === undefined ? {} : { image }),
    ...(claims === undefined ? {} : { claims }), ...(settings === undefined ? {} : { settings }),
    ...(providesLanguages === undefined ? {} : { providesLanguages: providesLanguages.map(({ syntax, ...language }) => language) }), ...(unavailableReason === undefined ? {} : { unavailableReason }) };
}

function inspectionStatus(hasSources: boolean, results: AnalysisResults): Report['status'] {
  if (results.hasBlockingDiagnostics()) return 'partial';
  return !hasSources && !results.completedInspection ? 'not-applicable' : 'complete';
}
