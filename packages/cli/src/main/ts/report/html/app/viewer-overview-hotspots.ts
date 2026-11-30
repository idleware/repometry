import type { Finding, QualitySummary } from '../../json/wire/domain-types.js';
import type { InspectionDetails } from '../../json/wire/inspection-details-model.js';
import { renderSunburst } from './viewer-code-map.js';
import type { SunburstOptions } from './viewer-code-map.js';
import { dependencyRing } from './viewer-dependency-ring.js';
import { codeByLanguage, languageRing } from './viewer-language-ring.js';
import { flaggedPackages } from './viewer-dependency-rows.js';
import { byId, count, notice, parentPath, quantity } from './viewer-dom.js';
import { hotspotScore, scorePeak } from './viewer-file-figures.js';
import { issueLevels } from './viewer-issue-group.js';
import { licenseRing } from './viewer-license-ring.js';
import { securityCategories } from './viewer-files.js';
import type { BuiltinHotspot, Metrics } from './viewer-inspection.js';
import { band, bandLimits } from './viewer-map-scale.js';
import { mapStub } from './viewer-map-shape.js';
import { securityGrades, securityRisks } from './viewer-metrics.js';
import type { BuiltinMetric } from './viewer-metrics.js';
import { href } from './viewer-route.js';

type RankedHotspot = Exclude<BuiltinHotspot, 'churn'>;

const titles: Record<RankedHotspot, string> = {
  complexity: 'Maintainability hotspots',
  cognitive: 'Cognitive complexity hotspots',
  duplication: 'Duplication hotspots',
  missedLines: 'Coverage hotspots',
};

/** What the Overview ranks for each quality area: coverage by uncovered lines, the rest by complexity. */
function hotspotOf(area: BuiltinMetric): RankedHotspot {
  if (area === 'coverage') return 'missedLines';
  return area === 'cognitive' || area === 'duplication' ? area : 'complexity';
}

/** The ranking's heading and link show only when there is something to rank. */
function listHeading(visible: boolean): void {
  byId('overview-hotspots-title').parentElement!.hidden = !visible;
}

/** Nothing measured: the grey map stands alone; the quality area's tab already says what is missing. */
function unranked(): void {
  listHeading(false);
  byId('overview-hotspot-list').replaceChildren();
}

function allLink(target: string, visible: boolean): void {
  const all = document.querySelector<HTMLAnchorElement>('#all-hotspots')!;
  all.href = target;
  all.hidden = !visible;
}

/** The compact map, drawn again in place when its shape changes. */
function overviewMap(details: InspectionDetails, sha: string, options: Pick<SunburstOptions, 'metric' | 'levels' | 'muted'>): void {
  const chart = byId('overview-sunburst');
  const map = () => chart.replaceChildren(renderSunburst(details, {
    ...options, compact: true, href: (page, link) => href({ page, sha, ...link }), reshape: map,
  }));
  map();
}

/** A ranked file: its name over its folder, linked, with its score in a chip. A file in the root has no folder to name. */
function hotspotRow(path: string, target: string, chip: HTMLElement): HTMLLIElement {
  return rankedRow(path.slice(path.lastIndexOf('/') + 1), parentPath(path), target, chip);
}

/** A ranked row: a name over the place it sits in, linked, with its score in a chip. */
function rankedRow(title: string, directory: string, target: string, chip: HTMLElement): HTMLLIElement {
  const link = document.createElement('a');
  link.href = target;
  const label = document.createElement('span');
  label.className = 'hotspot-name';
  const name = document.createElement('strong');
  name.textContent = title;
  label.append(name);
  if (directory) {
    const parent = document.createElement('small');
    parent.textContent = directory;
    label.append(parent);
  }
  link.append(label, chip);
  const row = document.createElement('li');
  row.append(link);
  return row;
}

function hotspotList(rows: readonly HTMLLIElement[]): HTMLOListElement {
  const list = document.createElement('ol');
  list.className = 'overview-hotspot-list';
  list.append(...rows);
  return list;
}

function rankedFiles(details: InspectionDetails, metric: RankedHotspot): { path: string; value: number | null; entry: Metrics | undefined }[] {
  const byPath = new Map(details.metrics.files.map(file => [file.path, file]));
  return (details.metrics.hotspots[metric] ?? []).slice(0, 5).map(path => {
    const entry = byPath.get(path);
    return { path, value: entry ? hotspotScore(entry, metric) : null, entry };
  });
}

/** The Overview's hotspot column for the selected quality area: the compact map and the top five files. */
export function renderOverviewHotspots(details: InspectionDetails, sha: string, area: BuiltinMetric, scanned: boolean,
  legal?: QualitySummary['legal']): void {
  const aside = byId('overview-hotspots');
  aside.removeAttribute('aria-busy');
  aside.classList.remove('overview-stale');
  listHeading(true);
  if (area === 'legal') {
    renderLegalHotspots(details, sha, legal);
    return;
  }
  if (area === 'security') {
    renderSecurityHotspots(details, sha, scanned);
    return;
  }
  if (area === 'dependencies') {
    renderDependencyHotspots(details, sha);
    return;
  }
  if (area === 'code-lines') {
    renderDigestHotspots(details, sha);
    return;
  }
  const metric = hotspotOf(area);
  byId('overview-hotspots-title').textContent = titles[metric];
  overviewMap(details, sha, { metric });
  allLink(href({ page: 'hotspots', sha }), true);
  const top = rankedFiles(details, metric);
  const peak = scorePeak(top.map(item => item.value));
  const rows = top.map(({ path, value, entry }) => {
    const score = document.createElement('span');
    score.className = 'chip';
    score.textContent = count(value);
    if (value !== null && entry) score.dataset.band = String(band(entry, metric, value, peak, bandLimits(details, metric)));
    return hotspotRow(path, href({ page: 'metrics', sha, file: path, directory: parentPath(path) }), score);
  });
  const output = byId('overview-hotspot-list');
  if (rows.length) output.replaceChildren(hotspotList(rows));
  else if (metric === 'missedLines' && !details.metrics.files.some(file => file.lineCoverage)) unranked();
  else notice(output, 'No files in this ranking.');
}

/** Each file's worst finding, in the steps of the security mark. */
const levelSteps = { low: 1, unknown: 1, medium: 2, high: 3, critical: 4 } as const;

function securityFindings(details: InspectionDetails): (Finding & { readonly path: string })[] {
  const sensitive = new Set<string>(securityCategories);
  return (details.findings ?? []).filter((finding): finding is Finding & { path: string } => sensitive.has(finding.category) && Boolean(finding.path));
}

/**
 * Security has no measure of its own on the map: the map shows sizes in grey, and the list ranks files by their
 * scanner findings. Without a scanner report there is nothing to rank, and the grey map says so.
 */
function renderSecurityHotspots(details: InspectionDetails, sha: string, scanned: boolean): void {
  byId('overview-hotspots-title').textContent = 'Security hotspots';
  const findings = securityFindings(details);
  const levels = new Map<string, number>();
  const counts = new Map<string, number>();
  for (const finding of findings) {
    levels.set(finding.path, Math.max(levels.get(finding.path) ?? 0, levelSteps[finding.level]));
    counts.set(finding.path, (counts.get(finding.path) ?? 0) + 1);
  }
  overviewMap(details, sha, { metric: 'complexity', ...scanned ? { levels } : { muted: true } });
  allLink(href({ page: 'issues', sha }), scanned);
  if (!scanned) {
    unranked();
    return;
  }
  // The worst level first, then the most findings; the chip names the level, as the map colours it.
  const top = [...levels].sort((a, b) => b[1] - a[1] || counts.get(b[0])! - counts.get(a[0])! || a[0].localeCompare(b[0])).slice(0, 5);
  const output = byId('overview-hotspot-list');
  if (!top.length) {
    notice(output, 'No security findings.');
    return;
  }
  output.replaceChildren(hotspotList(top.map(([path, level]) => {
    const score = document.createElement('span');
    score.className = 'chip chip-level';
    score.dataset.level = String(level);
    score.textContent = securityGrades[level]!;
    score.title = `${securityRisks[level]} · ${quantity(counts.get(path)!, 'finding')}`;
    return hotspotRow(path, href({ page: 'issues', sha, query: path }), score);
  })));
}

/**
 * Legal has no files to map: the ring shows the checked dependencies by license kind, and the list names the
 * dependencies the policy flagged, the most severe first, each leading to its findings.
 */
function renderLegalHotspots(details: InspectionDetails, sha: string, legal: QualitySummary['legal']): void {
  byId('overview-hotspots-title').textContent = 'Flagged dependencies';
  byId('overview-sunburst').replaceChildren(licenseRing(legal));
  allLink(href({ page: 'issues', sha, category: 'legal' }), legal !== undefined);
  if (legal === undefined) {
    unranked();
    return;
  }
  const flagged = (details.findings ?? []).filter(finding => finding.category === 'legal' && finding.anchor && finding.anchor !== '(file)');
  const top = [...flagged].sort((a, b) => levelSteps[b.level] - levelSteps[a.level] || a.anchor!.localeCompare(b.anchor!)).slice(0, 5);
  const output = byId('overview-hotspot-list');
  if (!top.length) {
    notice(output, 'No flagged dependencies.');
    return;
  }
  output.replaceChildren(hotspotList(top.map(finding => {
    const level = levelSteps[finding.level];
    const score = document.createElement('span');
    score.className = 'chip chip-level';
    score.dataset.level = String(level);
    score.textContent = securityGrades[level]!;
    score.title = finding.message;
    return rankedRow(finding.anchor!, finding.path ?? '', href({ page: 'issues', sha, category: 'legal', query: finding.anchor! }), score);
  })));
}

/**
 * Dependencies have no files to map either: the ring splits the packages by the label sets their lockfiles gave them,
 * read from the inspection's dependency file, and the list names the packages the policy flagged, each by its worst
 * level as the Dependencies page shows it.
 */
/** The Digest's column: the code by language as a ring, and the largest files by code lines. */
function renderDigestHotspots(details: InspectionDetails, sha: string): void {
  byId('overview-hotspots-title').textContent = 'Largest files';
  byId('overview-sunburst').replaceChildren(languageRing(details));
  const largest = details.metrics.files.filter(entry => (entry.quality?.codeLines ?? 0) > 0)
    .sort((left, right) => right.quality!.codeLines! - left.quality!.codeLines! || left.path.localeCompare(right.path)).slice(0, 5);
  allLink(href({ page: 'metrics', sha }), largest.length > 0);
  const output = byId('overview-hotspot-list');
  if (!largest.length || !codeByLanguage(details.metrics.files).length) {
    notice(output, 'No code lines in this inspection.');
    return;
  }
  output.replaceChildren(hotspotList(largest.map(entry => {
    const lines = document.createElement('span');
    lines.className = 'chip';
    lines.textContent = count(entry.quality!.codeLines!);
    return hotspotRow(entry.path, href({ page: 'metrics', sha, file: entry.path, directory: parentPath(entry.path) }), lines);
  })));
}

function renderDependencyHotspots(details: InspectionDetails, sha: string): void {
  const inputs = details.licenseInputs;
  byId('overview-hotspots-title').textContent = 'Packages with findings';
  byId('overview-sunburst').replaceChildren(dependencyRing(inputs, details.dependencyAsset));
  allLink(href({ page: 'dependencies', sha, show: 'findings' }), Boolean(inputs?.length));
  if (!inputs?.length) {
    unranked();
    return;
  }
  const top = flaggedPackages(details.findings, new Set(inputs.map(input => input.path))).slice(0, 5);
  const output = byId('overview-hotspot-list');
  if (!top.length) {
    notice(output, 'No packages with findings.');
    return;
  }
  output.replaceChildren(hotspotList(top.map(({ name, path, worst }) => {
    const state = document.createElement('span');
    state.className = 'fx-state';
    state.dataset.state = worst.level;
    state.textContent = issueLevels[worst.level];
    state.title = worst.message;
    return rankedRow(name, path, href({ page: 'dependencies', sha, package: name, ...inputs.length > 1 ? { lockfile: path } : {} }), state);
  })));
}

/**
 * The hotspot column while the inspection loads. A map and ranking already on screen stay, dimmed, until the next ones
 * replace them; on a first visit placeholders of the same size hold the column, so nothing beside it moves.
 */
export function overviewStub(sha: string): void {
  const chart = byId('overview-sunburst');
  const output = byId('overview-hotspot-list');
  allLink(href({ page: 'hotspots', sha }), true);
  const aside = byId('overview-hotspots');
  aside.setAttribute('aria-busy', 'true');
  listHeading(true);
  if (chart.querySelector('.fx-sunburst:not(.fx-map-stub)') && output.querySelector('.overview-hotspot-list')) {
    aside.classList.add('overview-stale');
    return;
  }
  chart.replaceChildren(mapStub());
  const list = document.createElement('ol');
  list.className = 'overview-hotspot-list overview-hotspot-stub';
  for (let row = 0; row < 5; row++) {
    const item = document.createElement('li');
    item.innerHTML = '<span><span class="stub-line"></span><span class="stub-line stub-line-short"></span></span><span class="stub-chip"></span>';
    list.append(item);
  }
  output.replaceChildren(list);
}
