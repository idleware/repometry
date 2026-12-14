import { isFinding, type Finding } from '@repometry/core/internal/model/finding.js';
import { isRecord } from '@repometry/core/internal/model/plugin-data.js';
import type { Report } from '@repometry/core/internal/model/report.js';
import { savedScannerEvidence } from '@repometry/core/internal/model/saved-imports.js';

export type ScannerEvidence = { readonly metadata: Readonly<Record<string, unknown>>; readonly findings: readonly Finding[] };

export function scannerInputs(report: Report): readonly ScannerEvidence[] | undefined {
  const value = report.pluginData?.products[savedScannerEvidence]?.[0]?.value;
  if (!Array.isArray(value)) return undefined;
  return value.flatMap(record => isRecord(record) && isRecord(record.metadata) && Array.isArray(record.findings)
    ? [{ metadata: record.metadata, findings: record.findings.filter(isFinding) }] : []);
}

export function legacyScanners(report: Report): readonly ScannerEvidence[] {
  const imports = report.appliedConfig.findingImports;
  const metadata = Array.isArray(imports) ? imports.filter(isRecord) : [];
  const rows = [...report.findings ?? [], ...report.ignoredFindings?.map(({ finding }) => finding) ?? []];
  return metadata.flatMap(item => {
    const tools = scannerTools(item).map(({ name }) => name);
    const matches = rows.filter(row => row.category === item.category && tools.includes(row.tool));
    const known = typeof item.imported === 'number' && matches.length === item.imported;
    const overlapping = metadata.some(other => other !== item && other.category === item.category
      && scannerTools(other).some(({ name }) => tools.includes(name)));
    // An older report can mix native and imported findings from the same scanner. Carry only proven identities.
    return known && !overlapping ? [{ metadata: item, findings: matches }] : [];
  });
}

function scannerTools(item: Readonly<Record<string, unknown>>) {
  return Array.isArray(item.tools) ? item.tools.filter(isRecord) : [];
}
