import { isRecord } from './plugin-data.js';
import type { Grade } from './quality-summary.js';

interface DebtModel {
  readonly name: 'basic-cocomo-organic';
  readonly scale: number;
  readonly exponent: number;
  readonly minutesPerPersonMonth: number;
}

export const debtModel: DebtModel = { name: 'basic-cocomo-organic', scale: 2.4, exponent: 1.05, minutesPerPersonMonth: 9600 };

export function technicalDebtRatio(effortMinutes: number, codeLines: number, model = debtModel): number | null {
  if (codeLines <= 0) return null;
  const ratio = effortMinutes / (model.scale * (codeLines / 1000) ** model.exponent * model.minutesPerPersonMonth);
  return Number.isFinite(ratio) ? ratio : null;
}

export function maintainabilityGrade(debtRatio: number): Grade {
  return debtRatio < 0.05 ? 'A' : debtRatio < 0.1 ? 'B' : debtRatio < 0.2 ? 'C' : debtRatio < 0.5 ? 'D' : 'F';
}

export function readDebtModel(model: unknown): DebtModel | null {
  if (!isRecord(model) || model.name !== 'basic-cocomo-organic' || !positiveNumber(model.scale)
    || !positiveNumber(model.exponent) || !positiveNumber(model.minutesPerPersonMonth)) return null;
  return { name: model.name, scale: model.scale, exponent: model.exponent, minutesPerPersonMonth: model.minutesPerPersonMonth };
}

function positiveNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}
