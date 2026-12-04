import type { Finding, StructuralObservation } from '@repometry/core/internal/engine/author-contracts.js';
import type { StructuralRules } from '@repometry/core/internal/engine/plugin.js';

export function structuralSmells(path: string, observations: readonly StructuralObservation[], rules: StructuralRules): Finding[] {
  const findings: Finding[] = [];
  const functionLimit = rules['function-complexity'].limit;
  const functionExcess = observations.reduce((total, { check, value }) =>
    total + (check === 'function-complexity' ? Math.max(0, value - functionLimit) : 0), 0);
  for (const { check, value, label, line, endLine, anchor } of observations) {
    const { limit, minutesPerExcess } = rules[check];
    if (value <= limit) continue;
    const chargedExcess = check === 'file-complexity' ? Math.max(0, value - limit - functionExcess) : value - limit;
    findings.push({ check, level: 'medium', path,
      message: `${label} ${value} (limit ${limit})`, line, endLine, effortMinutes: chargedExcess * minutesPerExcess,
      value, limit, anchor: anchor ?? '(file)' });
  }
  return findings;
}
