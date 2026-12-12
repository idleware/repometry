import { isRecord } from './plugin-data.js';
import type { Report } from './report.js';
import { canonicalMetricId, definitions } from './measurement.js';
import { legalSummary, type LegalSummary } from './legal-summary.js';

export { legalSummary, securityGrade } from './legal-summary.js';

export type Grade = 'A' | 'B' | 'C' | 'D' | 'F';

export interface QualitySummary {
  readonly legal?: LegalSummary;
  readonly codeLines: number | null;
  readonly comments: number | null;
  readonly classes: number | null;
  readonly cognitiveComplexity: number | null;
  readonly duplication: { readonly duplicatedLines: number; readonly codeLines: number; readonly ratio: number | null } | null;
  readonly maintainability: {
    readonly smells: number;
    readonly effortMinutes: number;
    readonly debtRatio: number | null;
    readonly grade: Grade | null;
    readonly gradeCoverage?: { readonly measuredFiles: number; readonly totalFiles: number };
  } | null;
}

interface DebtModel {
  readonly name: 'basic-cocomo-organic';
  readonly scale: number;
  readonly exponent: number;
  readonly minutesPerPersonMonth: number;
}

export const debtModel: DebtModel = { name: 'basic-cocomo-organic', scale: 2.4, exponent: 1.05, minutesPerPersonMonth: 9600 };

export function qualitySummary(report: Report): QualitySummary {
  const files = collectFileMeasures(report);
  // Totals cover the files that parsed; a file that does not parse is a diagnostic, not a gap in every total.
  const completeTotal = (id: string) => totalMeasured(files.get(id), report.scope.parsed);
  const codeLines = completeTotal(definitions.codeLines);
  const duplicatedLines = completeTotal(definitions.duplicatedLines);
  const legal = legalSummary(report);
  return {
    ...(legal === undefined ? {} : { legal }),
    codeLines,
    comments: completeTotal(definitions.comments),
    classes: completeTotal(definitions.classes),
    cognitiveComplexity: completeTotal(definitions.cognitiveComplexity),
    duplication: duplicatedLines === null || codeLines === null ? null
      : { duplicatedLines, codeLines, ratio: codeLines === 0 || duplicatedLines > codeLines ? null : duplicatedLines / codeLines },
    maintainability: gradeMeasuredFiles(report, files.get(definitions.codeLines), files.get(definitions.duplicatedLines)),
  };
}

const qualityMeasures = new Set<string>([definitions.codeLines, definitions.duplicatedLines,
  definitions.comments, definitions.classes, definitions.cognitiveComplexity]);

function collectFileMeasures(report: Report): Map<string, Map<string, number>> {
  const files = new Map<string, Map<string, number>>();
  for (const row of report.measurements) {
    if (row.target !== 'file') continue;
    const { path, definition, value } = row;
    const id = canonicalMetricId(definition);
    if (!qualityMeasures.has(id) || path === undefined || value === null || !Number.isSafeInteger(value) || value < 0) continue;
    let measured = files.get(id);
    if (!measured) files.set(id, measured = new Map());
    measured.set(path, (measured.get(path) ?? 0) + value);
  }
  return files;
}

function totalMeasured(values: ReadonlyMap<string, number> | undefined, expected: number): number | null {
  if (values?.size !== expected) return null;
  let total = 0;
  for (const value of values.values()) total += value;
  return total;
}

function gradeMeasuredFiles(report: Report, code: ReadonlyMap<string, number> | undefined,
  duplication: ReadonlyMap<string, number> | undefined): QualitySummary['maintainability'] {
  if (report.findings === undefined || code === undefined) return null;
  const skipped = new Set(report.ruleSkips?.filter(({ reason }) => reason === 'unmeasured')
    .map(({ path }) => path));
  const measured = new Map([...code].filter(([path]) => duplication?.has(path) && !skipped.has(path)));
  if (measured.size === 0) return null;
  const smells = report.findings.filter(finding => finding.category === 'duplication' || finding.category === 'structure');
  const totalFiles = report.scope.files;
  const complete = measured.size === totalFiles;
  // Issues of a partly measured file stay out with its code. Those of a file without measures, such as a stylesheet, count.
  const eligible = complete ? smells : smells.filter(({ path }) =>
    path !== undefined && (measured.has(path) || !(code.has(path) || skipped.has(path))));
  const effortMinutes = eligible.reduce((sum, finding) => sum + (finding.effortMinutes ?? 0), 0);
  const config = report.appliedConfig.maintainability;
  const model = isRecord(config) ? readDebtModel(config.debtModel) : null;
  const sized = totalMeasured(measured, measured.size);
  // The grade covers every parsed file it can measure and says how many files that is.
  const canGrade = complete || measured.size + skipped.size === report.scope.parsed;
  const debtRatio = !canGrade || !sized || model === null || eligible.some(finding => finding.effortMinutes === undefined)
    ? null : technicalDebtRatio(effortMinutes, sized, model);
  return { smells: smells.length, effortMinutes, debtRatio, grade: debtRatio === null ? null : maintainabilityGrade(debtRatio),
    ...(!complete && debtRatio !== null ? { gradeCoverage: { measuredFiles: measured.size, totalFiles } } : {}) };
}

function technicalDebtRatio(effortMinutes: number, codeLines: number, model = debtModel): number | null {
  if (codeLines <= 0) return null;
  const ratio = effortMinutes / (model.scale * (codeLines / 1000) ** model.exponent * model.minutesPerPersonMonth);
  return Number.isFinite(ratio) ? ratio : null;
}

function maintainabilityGrade(debtRatio: number): Grade {
  return debtRatio < 0.05 ? 'A' : debtRatio < 0.1 ? 'B' : debtRatio < 0.2 ? 'C' : debtRatio < 0.5 ? 'D' : 'F';
}

export function coverageGrade(ratio: number): Grade {
  return ratio >= 0.9 ? 'A' : ratio >= 0.8 ? 'B' : ratio >= 0.7 ? 'C' : ratio >= 0.6 ? 'D' : 'F';
}

/** The worst of the measured grades (A best, F worst); null when none was measured. */
export function lowestGrade(grades: readonly (Grade | null | undefined)[]): Grade | null {
  const order: readonly Grade[] = ['A', 'B', 'C', 'D', 'F'];
  let worst = -1;
  for (const grade of grades) if (grade) worst = Math.max(worst, order.indexOf(grade));
  return worst < 0 ? null : order[worst]!;
}

function readDebtModel(model: unknown): DebtModel | null {
  if (!isRecord(model) || model.name !== 'basic-cocomo-organic' || !positiveNumber(model.scale)
    || !positiveNumber(model.exponent) || !positiveNumber(model.minutesPerPersonMonth)) return null;
  return { name: model.name, scale: model.scale, exponent: model.exponent, minutesPerPersonMonth: model.minutesPerPersonMonth };
}

function positiveNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}
