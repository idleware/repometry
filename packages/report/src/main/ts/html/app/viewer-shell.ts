// The viewer's frame around the pages: the navigation tabs, the page switch, the Overview's quality tabs and chart.
import type { InspectionDetails } from '../../json/wire/inspection-details-model.js';
import type { PublicHistoryEntry } from '../../json/wire/public-history-model.js';
import type { ViewerData } from './viewer-data.js';
import { byId, count, element } from './viewer-dom.js';
import { labelOf } from './viewer-metrics.js';
import type { BuiltinMetric, Metric } from './viewer-metrics.js';
import { href, pages } from './viewer-route.js';
import type { Area, Page, Route } from './viewer-route.js';
import { charted, stableWindow } from './viewer-trend-data.js';
import type { TrendData } from './viewer-trend-data.js';
import { renderSeries } from './viewer-trend-series.js';

/** The metric each quality area charts, and back: the URL names the area, the tabs name its metric. */
export const areaMetrics: Readonly<Record<Area, BuiltinMetric>> = {
  digest: 'code-lines', maintainability: 'debt', coverage: 'coverage', security: 'security', legal: 'legal', dependencies: 'dependencies',
};

export function areaOf(metric: BuiltinMetric): Area | undefined {
  return (Object.keys(areaMetrics) as Area[]).find(area => areaMetrics[area] === metric);
}

/** The area the Overview opens on: maintainability where it was measured, else coverage, else complexity. */
export function firstArea({ reports, quality }: ViewerData): BuiltinMetric {
  if (reports.some(report => quality[report.sha]?.maintainability?.debtRatio != null)) return 'debt';
  if (reports.some(report => report.lineCoverage !== null)) return 'coverage';
  return reports.some(report => quality[report.sha]?.legal !== undefined) ? 'legal' : 'complexity';
}

/** The Overview's quality tabs: one selected and focusable, the arrows moving between the visible ones. */
export function verdictTabs(select: (metric: BuiltinMetric) => void) {
  const verdicts = document.querySelectorAll<HTMLButtonElement>('.verdict-tab');
  const mark = (chosen: BuiltinMetric) => {
    for (const verdict of verdicts) {
      const selected = verdict.dataset.metric === chosen;
      verdict.setAttribute('aria-selected', String(selected));
      verdict.tabIndex = selected ? 0 : -1;
    }
  };
  for (const verdict of verdicts) {
    verdict.addEventListener('click', () => {
      const metric = verdict.dataset.metric as BuiltinMetric;
      mark(metric);
      select(metric);
    });
    verdict.addEventListener('keydown', event => {
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
      const visible = [...verdicts].filter(item => !item.closest<HTMLElement>('.verdict')!.hidden);
      const next = visible[(visible.indexOf(verdict) + (event.key === 'ArrowRight' ? 1 : -1) + visible.length) % visible.length]!;
      next.focus();
      next.click();
    });
  }
  return mark;
}

export function showTab(page: Page, visible: boolean): void {
  const tab = document.querySelector<HTMLAnchorElement>(`#navigation a[data-page="${page}"]`);
  if (tab) tab.hidden = !visible;
}

/** Tabs follow the code: pages with nothing to show leave the bar, and issues and diagnostics carry their count. */
export function updateTabs(page: Page, findings: number, diagnostics: number): void {
  byId('issues-count').textContent = count(findings);
  byId('diagnostics-count').textContent = count(diagnostics);
  showTab('diagnostics', diagnostics > 0 || page === 'diagnostics');
}

export function updateDetailsTabs(page: Page, details: InspectionDetails): void {
  updateTabs(page, details.findings?.length ?? 0, details.diagnostics.length);
}

/** Shows the route's page and points the navigation at its commit; focus follows a page change made from the page. */
export function showPage(current: Route): void {
  const previousPage = pages.find(page => !byId(page).hidden);
  const focusWasInPage = previousPage !== undefined && byId(previousPage).contains(document.activeElement);
  for (const page of pages) byId(page).hidden = page !== current.page;
  if (previousPage && previousPage !== current.page) {
    window.scrollTo({ top: 0 });
    if (focusWasInPage) {
      const section = byId(current.page);
      section.tabIndex = -1;
      section.focus({ preventScroll: true });
    }
  }
  for (const link of document.querySelectorAll<HTMLAnchorElement>('#navigation a')) {
    const page = link.dataset.page as Page;
    link.href = href({ page, sha: current.sha });
    if (page === current.page) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  document.querySelector<HTMLAnchorElement>('.brand')!.href = href({ page: 'overview', sha: current.sha });
}

export function renderTrend(data: TrendData, selected: PublicHistoryEntry, metric: Metric, compact: boolean): void {
  // Enough inspections to show a curve, not a pair of dots; the Trends page holds the whole history.
  const size = compact ? 24 : 60;
  const { start, end } = stableWindow(data.reports, data.reports.indexOf(selected), size, 'overview');
  const shown = charted(data.reports.slice(start, end).reverse());
  const link = (sha: string) => href({ page: 'overview', sha });
  const chart = byId('chart');
  const hasData = renderSeries({ chart, key: byId('trend-key'), note: byId('trend-detail'), data, shown, metric, selected: selected.sha, link },
    { compact, height: compact ? undefined : 296, labelCurrent: false });
  chart.hidden = !hasData;
  byId('trend-empty').hidden = hasData;
  // With no chart, its empty line is the panel's one statement: no key, no reading notes, no second "not measured".
  byId('trend').dataset.empty = String(!hasData);
  // The figures under the chart state the value and its change, so the chart is named for screen readers only.
  byId('trend-title').textContent = `${labelOf(metric)} by commit`;
  if (!hasData) byId('trend-detail').hidden = true;
}

export async function readOptional<T>(path: string): Promise<T | null> {
  try {
    const response = await fetch(path);
    if (!response.ok) throw new Error(`Could not read ${path}`);
    return await response.json() as T;
  } catch {
    return null;
  }
}

/** The report's title, where the export gives one, in the tab and the header. A repo's full name sets its owner apart. */
export function showTitle(): void {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="repometry-project"]')!;
  const title = meta.content.trim();
  if (!title) return;
  document.title = `${title} · Repometry`;
  const owners = title.split('/');
  const name = owners.pop()!;
  // The gap around a slash is a margin: copied text and the accessible name keep the plain "owner/repo".
  byId('project-name').replaceChildren(...owners.flatMap(owner => [
    ...(meta.dataset.repository === undefined ? [`${owner}/`] : [element('span', 'topbar-owner', owner), element('span', 'topbar-slash', '/')]),
    element('wbr'),
  ]), name);
}
