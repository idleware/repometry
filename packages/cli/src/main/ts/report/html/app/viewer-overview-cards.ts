import type { InspectionContext } from '../../json/wire/inspection-context-model.js';
import type { Finding, QualitySummary } from '../../json/wire/domain-types.js';
import type { PublicHistoryEntry } from '../../json/wire/public-history-model.js';
import { dependencyCounts } from './viewer-dependency-data.js';
import type { DependencyCounts } from './viewer-dependency-data.js';
import { byId, count, percent, quantity } from './viewer-dom.js';
import { codeSmellCategories, securityCategories } from './viewer-files.js';
import { coverageGrade, legalFindings, securityGrades, securityRisks } from './viewer-metrics.js';
import { href } from './viewer-route.js';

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

/** The advisories plugin's findings: one per vulnerable package and advisory. */
function isAdvisoryFinding(finding: Finding): boolean {
  return finding.tool === 'advisories' && finding.rule === 'vulnerable-dependency';
}

/**
 * Whether every security finding at the commit is a known advisory on a dependency, so the Security card can lead to the
 * Advisories view instead of Issues: the advisories were checked and found some, and the inspection's findings, once
 * here, hold no other security finding. Without the findings it cannot tell, so it says no.
 */
export function advisoriesOnly(counts: DependencyCounts | undefined, findings: readonly Finding[] | undefined): boolean {
  if (counts?.advisoryStatus !== 'checked' || !(counts.vulnerable! > 0) || findings === undefined) return false;
  const security = findings.filter(finding => (securityCategories as readonly string[]).includes(finding.category));
  return security.length > 0 && security.every(isAdvisoryFinding);
}

export function advisoriesLink(sha: string): string {
  return href({ page: 'dependencies', sha, view: 'advisories' });
}

export function legalLink(sha: string): string {
  return href({ page: 'issues', sha, category: 'legal' });
}

export function uncoveredLink(sha: string): string {
  return href({ page: 'hotspots', sha, rank: 'missedLines' });
}

/** A progress ring for measured coverage. */
function ring(ratio: number): SVGSVGElement {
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
  arc.setAttribute('stroke-dasharray', `${ratio * length} ${length}`);
  // Flat ends keep the gap true to the value: a round cap would close 95.9% into a full circle and turn
  // a zero into a dot. A measured zero shows the track alone.
  svg.append(...(ratio > 0 ? [track, arc] : [track]));
  return svg;
}

export function renderInspection(report: PublicHistoryEntry): void {
  const lines = report.lineCoverage;
  const coverage = lines && lines.total > 0 ? lines.covered / lines.total : null;
  if (coverage === null) detailText('coverage-detail', 'No coverage report');
  else detailText('coverage-detail', `${percent(coverage)} of ${count(lines!.total)} lines`, coverage < 1 ? uncoveredLink(report.sha) : undefined);
  const mark = byId('coverage-mark');
  mark.replaceChildren(coverage === null ? '–' : ring(coverage));
  mark.dataset.grade = coverage === null ? 'none' : coverageGrade(coverage);
  // Dependencies have no grade: the card counts the packages and leads to them.
  const dependencies = dependencyCounts(report);
  // No counts: the inspection recorded no inventory, as before this Repometry version. Counts over no input: none found.
  if (!dependencies) detailText('dependencies-detail', 'No dependency data');
  else if (dependencies.inputs === 0) detailText('dependencies-detail', 'No lockfile');
  else detailText('dependencies-detail', quantity(dependencies.total, 'package'), href({ page: 'dependencies', sha: report.sha }));
}

export function renderQuality(report: PublicHistoryEntry, quality: QualitySummary | undefined): void {
  const maintainability = quality?.maintainability ?? null;
  const grade = byId('maintainability');
  grade.textContent = maintainability?.grade ?? '–';
  grade.dataset.grade = maintainability?.grade ?? 'none';
  if (!maintainability) detailText('maintainability-detail', 'Not measured');
  else detailText('maintainability-detail', quantity(maintainability.smells, 'code smell'), maintainability.smells > 0 ? smellsLink(report.sha) : undefined);
  renderLegal(report.sha, quality?.legal);
  // The Digest card's one line: the history's length, else the size of the code, else of the tree.
  const commits = (report as { readonly commitCount?: number }).commitCount;
  detailText('digest-detail', commits !== undefined ? quantity(commits, 'commit')
    : quality?.codeLines != null ? quantity(quality.codeLines, 'code line') : quantity(report.files, 'file'));
}

function renderLegal(sha: string, legal: QualitySummary['legal']): void {
  const mark = byId('legal-mark');
  mark.textContent = legal?.grade ?? '–';
  mark.dataset.grade = legal?.grade ?? 'none';
  if (legal === undefined) {
    detailText('legal-detail', 'No license data');
    return;
  }
  const findings = legalFindings(legal);
  const { unknownLicenses = 0, deniedLicenses = 0 } = legal;
  const other = findings - unknownLicenses - deniedLicenses;
  const detail = unknownLicenses || deniedLicenses ? [
    ...(unknownLicenses ? [`${count(unknownLicenses)} without a known license`] : []),
    ...(deniedLicenses ? [`${count(deniedLicenses)} denied`] : []),
    ...(other > 0 ? [quantity(other, 'other finding')] : []),
  ].join(', ') : findings ? quantity(findings, 'finding') : 'No findings';
  detailText('legal-detail', detail, findings ? legalLink(sha) : undefined);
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

/**
 * The Security card from the scanners' counts. Its counts lead to the security findings on Issues, or to the
 * Advisories view where they are all known advisories on dependencies, which the commit's details tell.
 */
export function renderScannerContext(context: InspectionContext | undefined, sha: string,
  advisories?: { readonly counts?: DependencyCounts | undefined; readonly findings?: readonly Finding[] | undefined }): void {
  const security = context?.security;
  const mark = byId('security-mark');
  const step = security ? securityStep(security) : null;
  mark.textContent = step === null ? '–' : securityGrades[step]!;
  mark.title = step === null ? '' : `Security ${securityGrades[step]}: ${securityRisks[step]!.toLowerCase()}`;
  mark.dataset.severity = step === null ? 'none' : severities[step];
  // The mark carries the level; the text gives the counts by severity.
  const { text, counted } = securityText(security);
  const target = advisoriesOnly(advisories?.counts, advisories?.findings) ? advisoriesLink(sha) : securityLink(sha);
  detailText('security-detail', text, counted ? target : undefined);
}

const octocat = 'M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z';

/** The repository's home page from the forge's file-page template: the part before the revision and the file view. */
export function repositoryHome(web: string | undefined): string | undefined {
  if (!web) return undefined;
  const home = web.slice(0, web.indexOf('{') < 0 ? web.length : web.indexOf('{'))
    .replace(/\/(?:-\/)?(?:blob|tree|src|raw)(?:\/(?:commit|branch))?\/?$/, '').replace(/\/+$/, '');
  return /^https?:\/\/[^/]+\/./i.test(home) ? home : undefined;
}

/**
 * The Digest card's repository: a link beside the name and the forge's mark where the export names a forge page.
 * Without one (a local view, a private remote) the card keeps the plain mark and no link.
 */
export function renderRepository(sources: { readonly provider: string; readonly web?: string } | undefined): void {
  const home = repositoryHome(sources?.web);
  const link = byId('digest-link') as HTMLAnchorElement;
  link.hidden = home === undefined;
  if (home === undefined) return;
  link.href = home;
  link.rel = 'noopener';
  link.title = new URL(home).host + new URL(home).pathname;
  link.setAttribute('aria-label', `Open ${link.title}`);
  if (sources!.provider !== 'github') return;
  const namespace = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(namespace, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('focusable', 'false');
  svg.classList.add('mark-forge');
  const path = document.createElementNS(namespace, 'path');
  path.setAttribute('d', octocat);
  svg.append(path);
  byId('digest-mark').replaceChildren(svg);
}

/** The Digest tab's head: the manifest's description and keywords at the commit; hidden on other tabs and without them. */
export function renderDigestHead(shown: boolean, project: { readonly description?: string; readonly keywords?: readonly string[] } | undefined): void {
  const head = byId('digest-head');
  const keywords = project?.keywords?.filter(word => word.trim()) ?? [];
  head.hidden = !shown || (!project?.description && !keywords.length);
  if (head.hidden) return;
  const about = byId('digest-about');
  about.textContent = project?.description ?? '';
  about.hidden = !project?.description;
  const list = byId('digest-keywords');
  list.replaceChildren(...keywords.map(word => Object.assign(document.createElement('li'), { textContent: word })));
  list.hidden = !keywords.length;
}
