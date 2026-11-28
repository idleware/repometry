import type { Finding, StructuralObservation } from '@repometry/core/internal/engine/author-contracts.js';
import { structuralRules } from '@repometry/core/internal/profile/maintainability.js';

export function structuralSmells(path: string, observations: readonly StructuralObservation[]): Finding[] {
  const findings: Finding[] = [];
  const functionLimit = structuralRules['function-complexity'].limit;
  const functionExcess = observations.reduce((total, { check, value }) =>
    total + (check === 'function-complexity' ? Math.max(0, value - functionLimit) : 0), 0);
  for (const { check, value, label, line, endLine, anchor } of observations) {
    const { limit, minutesPerExcess } = structuralRules[check];
    if (value <= limit) continue;
    const chargedExcess = check === 'file-complexity' ? Math.max(0, value - limit - functionExcess) : value - limit;
    findings.push({ check, level: 'medium', path,
      message: `${label} ${value} (limit ${limit})`, line, endLine, effortMinutes: chargedExcess * minutesPerExcess,
      value, limit, anchor: anchor ?? '(file)' });
  }
  return findings;
}
