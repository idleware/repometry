import type { Report } from './report.js';
import type { Grade } from './quality-summary.js';
import { checkedDependencies, licenseInputSummaries, type LicenseKindCounts } from './license-evidence.js';
import { checkedProjectLicense } from './project-license.js';
import { checkedForeignCode } from './foreign-code.js';

export interface LegalSummary {
  readonly grade: Grade;
  readonly checked: number;
  readonly inputs: number;
  readonly unknownLicenses?: number;
  readonly deniedLicenses?: number;
  readonly licenseKinds?: LicenseKindCounts;
  readonly low: number;
  readonly medium: number;
  readonly high: number;
  readonly unknown: number;
}

export function legalSummary(report: Report): LegalSummary | undefined {
  const scanned = report.measurements.filter(row => row.definition === checkedDependencies);
  if (!scanned.length && !report.measurements.some(({ definition }) => definition === checkedProjectLicense || definition === checkedForeignCode)) return undefined;
  const { counts, deniedLicenses, unknownLicenses } = legalFindings(report, new Set(scanned.map(({ path }) => path)));
  const checked = scanned.reduce((total, row) => total + (row.value ?? 0), 0);
  const licenseKinds = countedLicenseKinds(report, checked);
  return { ...counts, grade: securityGrade(counts), checked, inputs: scanned.length,
    ...(licenseKinds === undefined ? {} : { licenseKinds }),
    ...(unknownLicenses > 0 ? { unknownLicenses } : {}), ...(deniedLicenses > 0 ? { deniedLicenses } : {}) };
}

function legalFindings(report: Report, licenseInputs: ReadonlySet<string | undefined>) {
  const counts = { low: 0, medium: 0, high: 0, unknown: 0 };
  let unknownLicenses = 0;
  let deniedLicenses = 0;
  for (const finding of report.findings ?? []) {
    if (finding.category !== 'legal') continue;
    counts[finding.level === 'critical' ? 'high' : finding.level]++;
    if (finding.path !== undefined && licenseInputs.has(finding.path)) {
      if (finding.rule === 'unknown-license') unknownLicenses++;
      if (finding.rule === 'denied-license') deniedLicenses++;
    }
  }
  return { counts, deniedLicenses, unknownLicenses };
}

function countedLicenseKinds(report: Report, checked: number): LicenseKindCounts | undefined {
  const sources = licenseInputSummaries(report.pluginData?.products);
  if (!sources) return undefined;
  const totals = { osi: 0, other: 0, unknown: 0 };
  for (const { licenseKinds: { osi, other, unknown } } of sources) {
    totals.osi += osi;
    totals.other += other;
    totals.unknown += unknown;
  }
  return totals.osi + totals.other + totals.unknown === checked ? totals : undefined;
}

/**
 * Security as a grade, not a risk level: A with no findings, then B, C, D and F by the worst severity found
 * (low or unclassified, medium, high, critical). A high risk is a low grade.
 */
export function securityGrade(counts: { readonly critical?: number; readonly high: number; readonly medium: number;
  readonly low: number; readonly unknown: number }): Grade {
  return counts.critical ? 'F' : counts.high ? 'D' : counts.medium ? 'C' : counts.low || counts.unknown ? 'B' : 'A';
}
