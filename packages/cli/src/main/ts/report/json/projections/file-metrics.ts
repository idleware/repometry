import { canonicalFileTypeId, fileTypeId, fileTypes } from '@repometry/core/internal/model/file-types.js';
import type { LanguageLookup } from '@repometry/core/internal/model/language.js';
import { isRecord } from '@repometry/core/internal/engine/plugin.js';
import type { Measurement } from '@repometry/core/internal/model/measurement.js';
import { canonicalMetricId, definitions } from '@repometry/core/internal/model/measurement.js';
import { legacySyntaxPlugin } from './inspection-context.js';
import type { Report } from '../validation/report.js';
import type { ChurnWindow } from '@repometry/core/internal/model/churn.js';
import { comparePaths } from '@repometry/core/internal/model/snapshot.js';
import { metricProjection } from './metric-values.js';

import { inspectionHotspots } from '../wire/inspection-hotspots.js';
import { fileMetricsSchema } from '../wire/file-metrics-model.js';
import type { Complexity, DirectoryMetrics, FileMetricsReport, Maintainability, Metrics, Quality } from '../wire/file-metrics-model.js';

type Projection = NonNullable<ReturnType<typeof metricProjection>>;
type Inventory = NonNullable<NonNullable<Report['pluginData']>['inventory']>[number];
type Finding = NonNullable<Report['findings']>[number];
type Language = { id: string; label?: string; color?: string; analysed: boolean };
type Display = { readonly label?: string; readonly color?: string };
type Collector = (file: (path: string) => Metrics, path: string, value: number, duplicated: Map<string, number>) => void;

export function fileMetrics(report: Report, registry: LanguageLookup = { id: fileTypeId, catalog: [] }): FileMetricsReport {
  const byPath = new Map<string, Metrics>();
  const pluginMetrics = metricProjection(report);
  const recorded = new Map(report.pluginData?.languages?.map(item => [canonicalFileTypeId(item.id), item]));
  const languageCatalog = new Map([...fileTypes, ...registry.catalog, ...recorded.values()].map(item => [canonicalFileTypeId(item.id), item]));
  const { languages, languageIndex } = languageTable(languageCatalog);
  const file = (path: string): Metrics => entry(byPath, path, emptyMetrics);
  function diagnosticTarget({ path, operation }: Report['diagnostics'][number]): Metrics | undefined {
    if (path === undefined) return undefined;
    return createsFile(operation) ? file(path) : byPath.get(path);
  }

  for (const item of report.pluginData?.inventory ?? []) {
    addInventory(file(item.path), item, languageIndex(inventoryLanguage(item, recorded), item.analysed));
  }
  const duplicatedLines = collectMeasurements(report.measurements, file, pluginMetrics !== undefined);
  const skipped = new Set(report.ruleSkips?.map(({ path }) => path));
  addDuplication(byPath, duplicatedLines, path => report.findings !== undefined && !skipped.has(path));
  addSmells(byPath, report.findings ?? []);
  const targets = report.diagnostics.map(diagnosticTarget);
  const assigned = targets.filter(target => target !== undefined);
  for (const target of assigned) target.diagnosticCount++;

  const files = [...byPath.values()].sort(byName);
  const directories = new Map<string, DirectoryMetrics>();
  for (const metrics of files) {
    const measured = [metrics.lines, metrics.lineCoverage, metrics.functions].some(known);
    metrics.language ??= languageIndex(registry.id(metrics.path), measured);
    projectFile(metrics, pluginMetrics);
    rollUpFile(directories, metrics);
  }
  if (pluginMetrics) directories.forEach(directory => applyDirectoryProjection(directory, pluginMetrics));

  return { schema: fileMetricsSchema, subject: report.subject, generatedAt: report.generatedAt,
    status: report.status, scope: report.scope, files, directories: [...directories.values()].sort(byName),
    unassignedDiagnostics: targets.length - assigned.length,
    ...(pluginMetrics === undefined ? {} : { catalog: pluginMetrics.catalog }),
    ...(languages.length === 0 ? {} : { languages }),
    ...readChurnWindow(report.appliedConfig),
    hotspots: inspectionHotspots(files) };
}

const fallbackLabels = new Map([['other', 'Other']]);

/** Numbers languages in the order files first name them. */
function languageTable(catalog: ReadonlyMap<string, Display>) {
  const languages: Language[] = [];
  const indexes = new Map<string, number>();
  function languageIndex(id: string, analysed: boolean): number {
    const existing = indexes.get(id);
    if (existing !== undefined) {
      languages[existing]!.analysed ||= analysed;
      return existing;
    }
    indexes.set(id, languages.length);
    const display = catalog.get(id);
    languages.push({ id, label: display?.label ?? fallbackLabels.get(id) ?? id.toUpperCase(),
      ...(display?.color === undefined ? {} : { color: display.color }), analysed });
    return languages.length - 1;
  }
  return { languages, languageIndex };
}

function inventoryLanguage({ path, language, provider }: Inventory, recorded: ReadonlyMap<string, unknown>): string {
  const id = canonicalFileTypeId(language);
  return provider !== undefined || recorded.has(id) ? id : fileTypeId(path, id);
}

function addInventory(metrics: Metrics, { lines, bytes, analysed, provider }: Inventory, language: number): void {
  metrics.lines = lines;
  if (bytes !== undefined) metrics.bytes = bytes;
  metrics.language = language;
  metrics.analysed = analysed;
  if (provider !== undefined) metrics.provider = provider;
}

/** Diagnostics from parsers name files that may have no other record. */
function createsFile(operation: string): boolean {
  return operation === `${legacySyntaxPlugin}/parse` || operation.startsWith('structure/');
}

function projectFile(metrics: Metrics, projection: Projection | undefined): void {
  if (projection && metrics.analysed !== false) setValues(metrics, projection.values(metrics.path));
  if (metrics.functions === 0 && !metrics.complexity && projection?.isAvailable(definitions.complexity, metrics.path) !== false) {
    metrics.complexity = { sum: 0, maximum: null, measuredFunctions: 0 };
  }
}

function setValues(metrics: Metrics, values: ReturnType<Projection['values']>): void {
  if (Object.keys(values).length) metrics.values = values;
}

const qualityFields = new Map<string, keyof Omit<Quality, 'duplication' | 'maintainability'>>([
  [definitions.codeLines, 'codeLines'], [definitions.comments, 'commentLines'], [definitions.classes, 'classes'],
  [definitions.cognitiveComplexity, 'cognitiveComplexity'], [definitions.churn, 'churn'],
]);

const qualityCounts = ['codeLines', 'commentLines', 'classes', 'cognitiveComplexity', 'churn'] as const;

/** Whole-number measurements by target and metric. */
const collectors = new Map<string, Collector>([
  ...[...qualityFields].map(([id, field]): [string, Collector] => [`file ${id}`, (file, path, value) => {
    quality(file(path))[field] = value;
  }]),
  [`file ${definitions.lines}`, (file, path, value) => { file(path).lines = value; }],
  [`file ${definitions.functions}`, (file, path, value) => { file(path).functions = value; }],
  [`file ${definitions.duplicatedLines}`, (_file, path, value, duplicated) => { duplicated.set(path, value); }],
  [`function ${definitions.complexity}`, (file, path, value) => {
    const metrics = file(path);
    metrics.complexity = addComplexity(metrics.complexity, { sum: value, maximum: value, measuredFunctions: 1 });
  }],
]);

function collectMeasurements(rows: readonly Measurement[], file: (path: string) => Metrics, includeMeasuredFiles: boolean) {
  const duplicated = new Map<string, number>();
  const located = rows.filter((row): row is Measurement & { readonly path: string } => Boolean(row.path));
  if (includeMeasuredFiles) located.forEach(({ path }) => file(path));
  for (const row of located) collectMeasurement(row, file, duplicated);
  return duplicated;
}

function collectMeasurement({ path, target, value, definition, covered, total }: Measurement & { readonly path: string },
  file: (path: string) => Metrics, duplicated: Map<string, number>): void {
  const id = canonicalMetricId(definition);
  if (target === 'file' && id === definitions.coverage && covered !== undefined && total !== undefined) {
    file(path).lineCoverage = { covered, total };
  }
  if (count(value, 0)) collectors.get(`${target} ${id}`)?.(file, path, value, duplicated);
}

function applyDirectoryProjection(directory: DirectoryMetrics, projection: Projection): void {
  setValues(directory, projection.values(directory.path, true));
  const unknown = (id: string) => !projection.isAvailable(id, directory.path, true);
  if (unknown(definitions.functions)) directory.functions = null;
  if (unknown(definitions.complexity)) directory.complexity = null;
  if (!directory.quality) return;
  for (const [, field] of [...qualityFields].filter(([id]) => unknown(id))) delete directory.quality[field];
  if ([definitions.duplicatedLines, definitions.codeLines].some(unknown)) delete directory.quality.duplication;
}

function addDuplication(byPath: ReadonlyMap<string, Metrics>, duplicated: ReadonlyMap<string, number>,
  tracked: (path: string) => boolean): void {
  for (const [path, duplicatedLines] of duplicated) addFileDuplication(byPath.get(path), duplicatedLines, tracked(path));
}

function addFileDuplication(metrics: Metrics | undefined, duplicatedLines: number, tracked: boolean): void {
  const codeLines = metrics?.quality?.codeLines;
  if (!metrics || codeLines === undefined || duplicatedLines > codeLines) return;
  const result = quality(metrics);
  result.duplication = { duplicatedLines, codeLines };
  if (tracked) result.maintainability = { smells: 0, effortMinutes: 0 };
}

const smellCategories = new Set<string>(['structure', 'duplication']);

/** Structure and duplication findings count against files whose maintainability is tracked. */
function addSmells(byPath: ReadonlyMap<string, Metrics>, findings: readonly Finding[]): void {
  const smells = findings.filter(({ path, category }) => path && smellCategories.has(category));
  for (const { path, effortMinutes } of smells) addSmell(byPath.get(path!)?.quality, effortMinutes);
}

function addSmell(observations: Quality | undefined, effortMinutes: number | undefined): void {
  if (!observations?.maintainability) return;
  observations.maintainability = addMaintainability(observations.maintainability, { smells: 1, effortMinutes: effortMinutes ?? null });
}

function emptyMetrics(path: string): Metrics {
  return { path, lines: null, functions: null, complexity: null, lineCoverage: null, diagnosticCount: 0 };
}

function emptyDirectory(path: string): DirectoryMetrics {
  return { ...emptyMetrics(path), files: 0, sizeMeasuredFiles: 0, coverageMeasuredFiles: 0 };
}

function entry<T>(entries: Map<string, T>, path: string, create: (path: string) => T): T {
  const existing = entries.get(path);
  if (existing) return existing;
  const created = create(path);
  entries.set(path, created);
  return created;
}

function byName(left: Metrics, right: Metrics): number {
  return comparePaths(left.path, right.path);
}

function rollUpFile(directories: Map<string, DirectoryMetrics>, file: Metrics): void {
  let path = file.path;
  do {
    path = path.slice(0, Math.max(0, path.lastIndexOf('/')));
    addToDirectory(entry(directories, path, emptyDirectory), file);
  } while (path !== '');
}

function addToDirectory(directory: DirectoryMetrics, file: Metrics): void {
  directory.files++;
  if (file.lines !== null) directory.sizeMeasuredFiles++;
  directory.lines = sumKnown(directory.lines, file.lines);
  if (file.bytes !== undefined) directory.bytes = plus(directory.bytes, file.bytes);
  directory.functions = sumKnown(directory.functions, file.functions);
  directory.complexity = addComplexity(directory.complexity, file.complexity);
  if (file.lineCoverage) {
    directory.coverageMeasuredFiles++;
    directory.lineCoverage = {
      covered: plus(directory.lineCoverage?.covered, file.lineCoverage.covered),
      total: plus(directory.lineCoverage?.total, file.lineCoverage.total),
    };
  }
  directory.diagnosticCount += file.diagnosticCount;
  if (file.quality) addQuality(quality(directory), file.quality);
}

function quality(metrics: Metrics): Quality {
  return metrics.quality ??= {};
}

function addQuality(target: Quality, source: Quality): void {
  for (const key of qualityCounts.filter(key => source[key] !== undefined)) target[key] = plus(target[key], source[key]!);
  if (source.duplication) {
    target.duplication = {
      duplicatedLines: plus(target.duplication?.duplicatedLines, source.duplication.duplicatedLines),
      codeLines: plus(target.duplication?.codeLines, source.duplication.codeLines),
    };
  }
  if (source.maintainability) {
    target.maintainability = addMaintainability(target.maintainability, source.maintainability);
  }
}

function readChurnWindow(config: Report['appliedConfig']): Pick<FileMetricsReport, 'churnWindow'> {
  const { churn, churnWindow } = config;
  if (!isRecord(churn) || !isRecord(churnWindow)) return {};
  const { lookbackDays, maxCommits } = churn;
  const { endingAt, commits, shallow, capReached } = churnWindow;
  if (!count(lookbackDays, 1) || !count(maxCommits, 1) || !count(commits, 0, maxCommits) || !timestamp(endingAt)) return {};
  if (typeof shallow !== 'boolean' || typeof capReached !== 'boolean') return {};
  return { churnWindow: { lookbackDays, maxCommits, endingAt, commits, shallow, capReached } };
}

function count(value: unknown, minimum: number, maximum = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function timestamp(value: unknown): value is ChurnWindow['endingAt'] {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function known(value: unknown): boolean {
  return value !== null;
}

function addMaintainability(left: Maintainability = { smells: 0, effortMinutes: 0 }, right: Maintainability): Maintainability {
  return { smells: left.smells + right.smells, effortMinutes: left.effortMinutes === null || right.effortMinutes === null
    ? null : left.effortMinutes + right.effortMinutes };
}

function plus(left: number | null | undefined, right: number): number {
  return (left ?? 0) + right;
}

function sumKnown(left: number | null, right: number | null): number | null {
  return right === null ? left : plus(left, right);
}

function addComplexity(left: Complexity | null, right: Complexity | null): Complexity | null {
  if (!right) return left;
  if (!left) return right;
  const maximum = left.maximum === null ? right.maximum : Math.max(left.maximum, right.maximum ?? left.maximum);
  return { sum: left.sum + right.sum, maximum, measuredFunctions: left.measuredFunctions + right.measuredFunctions };
}
