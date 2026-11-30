import type { Finding, QualitySummary } from '../../json/wire/domain-types.js';
import type { InspectionDetails } from '../../json/wire/inspection-details-model.js';
import { renderSunburst } from './viewer-code-map.js';
import type { SunburstOptions } from './viewer-code-map.js';
import { dependencyRing } from './viewer-dependency-ring.js';
import { codeByLanguage, languageRing } from './viewer-language-ring.js';
import { levelState } from './viewer-dependency-cells.js';
import { loadDependencies, loadedDependencies } from './viewer-dependency-data.js';
import type { DependencyInventory } from './viewer-dependency-data.js';
import { dependencyRows, findingLevels, findingsSort, hasFindings, packageRoute, worstFinding } from './viewer-dependency-rows.js';
import { basename, byId, count, element, link, notice, parentPath, quantity } from './viewer-dom.js';
import { hotspotScore, scorePeak } from './viewer-file-figures.js';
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
  return rankedRow(basename(path), parentPath(path), target, chip);
}

/** A ranked row: a name over the place it sits in, linked, with its score in a chip. */
function rankedRow(title: string, directory: string, target: string, chip: HTMLElement): HTMLLIElement {
  const label = element('span', 'hotspot-name');
  label.append(element('strong', '', title));
  if (directory) label.append(element('small', '', directory));
  const anchor = link(target, '');
  anchor.append(label, chip);
  const row = element('li');
  row.append(anchor);
  return row;
}

/** The ranked rows, or a quiet line saying there is nothing to rank. */
function ranking(rows: readonly HTMLLIElement[], empty: string): void {
  const output = byId('overview-hotspot-list');
  if (!rows.length) {
    notice(output, empty);
    return;
  }
  const list = element('ol', 'overview-hotspot-list');
  list.append(...rows);
  output.replaceChildren(list);
}

/** A level as a chip in the steps of the security mark, as the map colours them. */
function levelChip(level: number, title: string): HTMLElement {
  const chip = element('span', 'chip chip-level', securityGrades[level]);
  chip.dataset.level = String(level);
  chip.title = title;
  return chip;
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
  if (area === 'legal') renderLegalHotspots(details, sha, legal);
  else if (area === 'security') renderSecurityHotspots(details, sha, scanned);
  else if (area === 'dependencies') renderDependencyHotspots(details, sha);
  else if (area === 'code-lines') renderDigestHotspots(details, sha);
  else renderFileHotspots(details, sha, hotspotOf(area));
}

/** The files a measure ranks, on the map coloured by that measure. */
function renderFileHotspots(details: InspectionDetails, sha: string, metric: RankedHotspot): void {
  byId('overview-hotspots-title').textContent = titles[metric];
  overviewMap(details, sha, { metric });
  allLink(href({ page: 'hotspots', sha }), true);
  const top = rankedFiles(details, metric);
  const peak = scorePeak(top.map(item => item.value));
  const rows = top.map(({ path, value, entry }) => {
    const score = element('span', 'chip', count(value));
    const step = value !== null && entry ? String(band(entry, metric, value, peak, bandLimits(details, metric))) : undefined;
    // Coverage takes the grade steps, as its map and mark do; the other measures the heat steps.
    if (step !== undefined && metric === 'missedLines') {
      score.classList.add('chip-level');
      score.dataset.level = step;
    } else if (step !== undefined) score.dataset.band = step;
    return hotspotRow(path, href({ page: 'metrics', sha, file: path, directory: parentPath(path) }), score);
  });
  if (!rows.length && metric === 'missedLines' && !details.metrics.files.some(file => file.lineCoverage)) unranked();
  else ranking(rows, 'No files in this ranking.');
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
  ranking(top.map(([path, level]) => hotspotRow(path, href({ page: 'issues', sha, query: path }),
    levelChip(level, `${securityRisks[level]} · ${quantity(counts.get(path)!, 'finding')}`))), 'No security findings.');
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
  ranking(top.map(finding => {
    const target = href({ page: 'issues', sha, category: 'legal', query: finding.anchor! });
    return rankedRow(finding.anchor!, finding.path ?? '', target, levelChip(levelSteps[finding.level], finding.message));
  }), 'No flagged dependencies.');
}

/** The Digest's column: the code by language as a ring, and the largest files by code lines. */
function renderDigestHotspots(details: InspectionDetails, sha: string): void {
  byId('overview-hotspots-title').textContent = 'Largest files';
  byId('overview-sunburst').replaceChildren(languageRing(details));
  const largest = details.metrics.files.filter(entry => (entry.quality?.codeLines ?? 0) > 0)
    .sort((left, right) => right.quality!.codeLines! - left.quality!.codeLines! || left.path.localeCompare(right.path)).slice(0, 5);
  allLink(href({ page: 'metrics', sha }), largest.length > 0);
  const rows = largest.length && codeByLanguage(details.metrics.files).length ? largest.map(({ path, quality }) => {
    const target = href({ page: 'metrics', sha, file: path, directory: parentPath(path) });
    return hotspotRow(path, target, element('span', 'chip', count(quality!.codeLines!)));
  }) : [];
  ranking(rows, 'No code lines in this inspection.');
}

/**
 * Dependencies have no files to map either: the ring splits the packages by the label sets their lockfiles gave them,
 * and the list names the first packages the Dependencies page shows with findings, legal findings and advisories alike,
 * in its order: the most severe first, then the most findings. Both read the inspection's dependency file.
 */
function renderDependencyHotspots(details: InspectionDetails, sha: string): void {
  const inputs = details.licenseInputs;
  const asset = details.dependencyAsset;
  byId('overview-hotspots-title').textContent = 'Packages with findings';
  const ring = dependencyRing(inputs, asset);
  byId('overview-sunburst').replaceChildren(ring);
  allLink(href({ page: 'dependencies', sha, show: 'findings' }), Boolean(inputs?.length));
  if (!inputs?.length || asset === undefined) {
    unranked();
    return;
  }
  const rank = (inventory: DependencyInventory | null) => {
    const rows = inventory ? dependencyRows(inventory, details.findings) : [];
    const flagged = rows.filter(hasFindings);
    ranking(flagged.sort((a, b) => findingsSort(a) - findingsSort(b)).slice(0, 5).map(row => {
      const target = href({ page: 'dependencies', sha, ...packageRoute(rows, row) });
      // The chip names the worst level; a legal finding at that level says what was flagged.
      const level = findingLevels(row)[0]!;
      const legal = worstFinding(row.findings);
      return rankedRow(row.item.name, row.input.path, target, levelState(legal?.level === level ? legal : { level }));
    }), 'No packages with findings.');
  };
  const known = loadedDependencies(asset);
  if (known) return rank(known);
  // Until the file arrives the list stays empty, as the ring shows its frame alone; a ring replaced meanwhile means
  // another commit or area took the column.
  byId('overview-hotspot-list').replaceChildren();
  void loadDependencies(asset).then(inventory => { if (ring.isConnected) rank(inventory); });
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
  const list = element('ol', 'overview-hotspot-list overview-hotspot-stub');
  for (let row = 0; row < 5; row++) {
    const item = element('li');
    item.innerHTML = '<span><span class="stub-line"></span><span class="stub-line stub-line-short"></span></span><span class="stub-chip"></span>';
    list.append(item);
  }
  output.replaceChildren(list);
}
