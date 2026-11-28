import type { InspectionContext } from '../../json/wire/inspection-context-model.js';
import type { QualitySummary } from '../../json/wire/domain-types.js';
import type { PublicHistoryEntry } from '../../json/wire/public-history-model.js';
import { byId, count, percent, quantity } from './viewer-dom.js';
import { codeSmellCategories, securityCategories } from './viewer-files.js';
import { coverageGrade, formatMetric, gradeScope, legalFindings, metricValue, pluginSpec, securityGrades, securityRisks } from './viewer-metrics.js';
import type { Metric } from './viewer-metrics.js';
import { href } from './viewer-route.js';

/** Coverage kinds beyond lines, by their registry keys, in the words the Overview card uses for them. */
const coverageKinds = [['branch-coverage', 'Branches'], ['function-coverage', 'Functions']] as const satisfies readonly (readonly [string, string])[];

/** A detail that counts something leads to exactly what it counts, where the report has a page for it. */
export function detailText(id: string, text: string, link?: string): void {
  if (link === undefined) {
    byId(id).textContent = text;
    return;
  }
  const anchor = document.createElement('a');
  anchor.href = link;
  anchor.textContent = text;
  byId(id).replaceChildren(anchor);
}

/** Where each Overview figure leads: the findings it counts, the files it ranks, the function it names. */
export function smellsLink(sha: string): string {
  return href({ page: 'issues', sha, category: codeSmellCategories.join(',') });
}

export function securityLink(sha: string, level?: string): string {
  return href({ page: 'issues', sha, category: securityCategories.join(','), ...level ? { level } : {} });
}

export function legalLink(sha: string): string {
  return href({ page: 'issues', sha, category: 'legal' });
}

export function uncoveredLink(sha: string): string {
  return href({ page: 'hotspots', sha, rank: 'missedLines' });
}

/** A small progress ring for a ratio; an empty ring when there is no value. */
function ring(ratio: number | null): SVGSVGElement {
  const namespace = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(namespace, 'svg');
  svg.setAttribute('viewBox', '0 0 40 40');
  const track = document.createElementNS(namespace, 'circle');
  const arc = document.createElementNS(namespace, 'circle');
  for (const circle of [track, arc]) {
    circle.setAttribute('cx', '20');
    circle.setAttribute('cy', '20');
    circle.setAttribute('r', '16');
  }
  track.setAttribute('class', 'ring-track');
  arc.setAttribute('class', 'ring-arc');
  const length = 2 * Math.PI * 16;
  arc.setAttribute('stroke-dasharray', `${(ratio ?? 0) * length} ${length}`);
  // Flat ends keep the gap true to the value: a round cap would close 95.9% into a full circle and turn
  // a zero into a dot. An unknown or zero ratio shows the track alone.
  svg.append(...(ratio !== null && ratio > 0 ? [track, arc] : [track]));
  return svg;
}

/** Line coverage leads; the other kinds the coverage report carries follow on a quieter line. */
function renderCoverageKinds(report: PublicHistoryEntry): void {
  const kinds = coverageKinds.flatMap(([key, name]) => {
    const metric = key as Metric;
    const value = pluginSpec(metric) ? metricValue(report, metric, undefined) : null;
    if (value === null) return [];
    // Each kind keeps its number; a narrow card wraps between kinds, never inside one.
    const kind = document.createElement('span');
    kind.textContent = `${name} ${formatMetric(value, metric)}`;
    return [kind];
  });
  byId('coverage-kinds').replaceChildren(...kinds.flatMap((kind, index) => index ? [' · ', kind] : [kind]));
  byId('coverage-kinds').hidden = kinds.length === 0;
}

export function renderInspection(report: PublicHistoryEntry): void {
  const lines = report.lineCoverage;
  const coverage = lines && lines.total > 0 ? lines.covered / lines.total : null;
  if (coverage === null) detailText('coverage-detail', 'No coverage report');
  else detailText('coverage-detail', `${percent(coverage)} of ${count(lines!.total)} lines`, coverage < 1 ? uncoveredLink(report.sha) : undefined);
  const mark = byId('coverage-mark');
  mark.replaceChildren(ring(coverage));
  // The ring is coloured by the grade the coverage badge gives it.
  if (coverage === null) delete mark.dataset.grade;
  else mark.dataset.grade = coverageGrade(coverage);
  renderCoverageKinds(report);
}

export function renderQuality(report: PublicHistoryEntry, quality: QualitySummary | undefined): void {
  const maintainability = quality?.maintainability ?? null;
  const grade = byId('maintainability');
  grade.textContent = maintainability?.grade ?? '–';
  grade.dataset.grade = maintainability?.grade ?? 'none';
  if (!maintainability) detailText('maintainability-detail', 'Not measured');
  else detailText('maintainability-detail', quantity(maintainability.smells, 'code smell'), maintainability.smells > 0 ? smellsLink(report.sha) : undefined);
  const scope = byId('maintainability-scope');
  scope.textContent = gradeScope(quality) ?? '';
  scope.hidden = !scope.textContent;
  renderLegal(report.sha, quality?.legal);
}

function renderLegal(sha: string, legal: QualitySummary['legal']): void {
  const mark = byId('legal-mark');
  mark.textContent = legal?.grade ?? '–';
  mark.dataset.grade = legal?.grade ?? 'none';
  const scope = byId('legal-scope');
  if (legal === undefined) {
    scope.textContent = 'Add a lockfile with license data or import an SBOM.';
    detailText('legal-detail', 'No license data');
    return;
  }
  const { checked } = legal;
  scope.textContent = count(checked) + (checked === 1 ? ' dependency checked' : ' dependencies checked');
  const findings = legalFindings(legal);
  detailText('legal-detail', findings ? quantity(findings, 'finding') : 'No findings', findings ? legalLink(sha) : undefined);
}

type Security = NonNullable<InspectionContext['security']>;

/** The words of the five steps, as every grade has them: clear A, low B, medium C, high D, critical F. */
const severities = ['clear', 'low', 'medium', 'high', 'critical'] as const;

/** A grade like maintainability's, by the worst finding: 4 critical, 3 high, 2 medium, 1 anything else, 0 none. */
function securityStep(security: Security): number {
  const worst = [security.critical ?? 0, security.high, security.medium].findIndex(amount => amount > 0);
  if (worst >= 0) return 4 - worst;
  return security.low + security.unknown > 0 ? 1 : 0;
}

function securityText(security: Security | undefined): { text: string; counted: boolean } {
  if (!security) return { text: 'No scanner report', counted: false };
  const levels = ([['critical', security.critical ?? 0], ['high', security.high], ['medium', security.medium], ['low', security.low],
    ['unclassified', security.unknown]] as const).filter(([, amount]) => amount > 0);
  if (levels.length === 0) return { text: 'No findings', counted: false };
  return { text: levels.map(([name, amount]) => `${count(amount)} ${name}`).join(' · '), counted: true };
}

export function renderScannerContext(context: InspectionContext | undefined, sha: string): void {
  const security = context?.security;
  const mark = byId('security-mark');
  const step = security ? securityStep(security) : null;
  mark.textContent = step === null ? '–' : securityGrades[step]!;
  mark.title = step === null ? '' : `Security ${securityGrades[step]}: ${securityRisks[step]!.toLowerCase()}`;
  mark.dataset.severity = step === null ? 'none' : severities[step];
  // The mark carries the level; the text gives the counts by severity.
  const { text, counted } = securityText(security);
  detailText('security-detail', text, counted ? securityLink(sha) : undefined);
}
