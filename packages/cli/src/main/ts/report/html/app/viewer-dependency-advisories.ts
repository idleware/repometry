// The Dependencies page's Advisories view: the known advisories as a table, each with the packages it affects, and their totals.
import { advisoryColumns, advisoryRows, chainText, filterAdvisories, packageVersion, sortAdvisories } from './viewer-advisory-rows.js';
import type { AdvisoryColumnId, AdvisoryColumnSpec, AdvisoryRow } from './viewer-advisory-rows.js';
import { navigationButtons, searchField, segmented } from './viewer-controls.js';
import { advisoryTotalsPanel } from './viewer-dependency-aside.js';
import type { Links } from './viewer-dependency-aside.js';
import { advisoryState } from './viewer-dependency-cells.js';
import { sharedName } from './viewer-dependency-rows.js';
import type { DependencyCounts, DependencyInventory, DependencyRow } from './viewer-dependency-rows.js';
import { count, element, externalLink, link, scrollableTable } from './viewer-dom.js';
import { pageSize } from './viewer-inspection.js';
import { splitter } from './viewer-layout.js';
import { markSort, sortableTable } from './viewer-table-cells.js';

/** The reader's sort while the viewer stays open, by column, so it survives a commit whose table lacks a column. */
const settings: { sort: AdvisoryColumnId; ascending: boolean } = { sort: 'level', ascending: true };

/** The page's two views; a switch leaves the other view's search behind, since a CVE matches no package. */
export function viewSwitch(advisories: boolean, links: Links): HTMLElement {
  return segmented('View', [['', 'Packages'], ['advisories', 'Advisories']], advisories ? 'advisories' : '', value => {
    location.hash = links({ page: 'dependencies', ...value ? { view: 'advisories' as const } : {} });
  });
}

/** One line per affected package, so the package, its chain and nothing else line up across the row. */
function lines(row: AdvisoryRow, line: (item: DependencyRow) => HTMLElement): HTMLElement[] {
  return row.packages.map(item => {
    const result = line(item);
    result.classList.add('deps-advisory-line');
    return result;
  });
}

function cell(column: AdvisoryColumnSpec, row: AdvisoryRow, packageLink: (item: DependencyRow) => string): HTMLTableCellElement {
  const { advisory } = row;
  if (column.id === 'advisory') {
    const head = element('th', 'fx-path-column');
    head.scope = 'row';
    head.append(externalLink(advisory.url, row.label, 'deps-advisory-link'));
    return head;
  }
  const result = element('td', column.numeric ? 'numeric' : '');
  if (column.id === 'level') result.append(advisoryState(advisory));
  else if (column.id === 'cvss') result.textContent = advisory.cvss === undefined ? '' : advisory.cvss.toFixed(1);
  else if (column.id === 'package') {
    result.append(...lines(row, item => {
      const anchor = link(packageLink(item), item.item.name, 'deps-advisory-package');
      if (item.item.version) anchor.append(element('span', 'deps-version', `@${item.item.version}`));
      anchor.title = packageVersion(item);
      return anchor;
    }));
  } else if (column.id === 'fixed') result.append(element('span', 'deps-advisory-fixed-in', advisory.fixed.join(', ')));
  else if (column.id === 'chain') {
    result.append(...lines(row, item => {
      const text = chainText(item);
      const chain = element('span', 'deps-advisory-chain', text ?? ' ');
      if (text) chain.title = text;
      return chain;
    }));
  } else result.append(element('span', 'deps-advisory-text', advisory.summary));
  return result;
}

/**
 * The Advisories view: one row per advisory, the most severe first, each linked to its own page and to the packages it
 * affects on the Packages view. The search filters by advisory, package or summary; the totals follow the rows in view.
 */
export function advisoriesView(rows: readonly DependencyRow[], inventory: DependencyInventory, query: string, links: Links,
  counts?: DependencyCounts): HTMLElement {
  const all = advisoryRows(inventory, rows);
  const columns = advisoryColumns(all);
  const state = { query, page: 0 };
  const packageLink = (item: DependencyRow) =>
    links({ page: 'dependencies', package: item.item.name, ...sharedName(rows, item) ? { lockfile: item.input.path } : {} });

  const split = element('div', 'fx-split');
  const main = element('div', 'fx-main');
  split.append(main, splitter(split));

  const search = searchField('Filter advisories', 'Filter by advisory, package or summary');
  search.label.classList.add('fx-field-bare');
  search.input.value = state.query;
  const tools = element('div', 'fx-tools fx-metrics-tools');
  tools.append(viewSwitch(true, links), search.label);

  // The table sorts by index; the reader's choice is kept by column, and falls back to the level where that column is absent.
  const sorting = { sort: Math.max(0, columns.findIndex(column => column.id === settings.sort)), ascending: settings.ascending };
  if (columns[sorting.sort]!.id !== settings.sort) Object.assign(sorting, { sort: 1, ascending: true });
  const table = sortableTable(columns.map(column => ({ label: column.label, numeric: column.numeric ?? false, ascending: column.ascending })),
    sorting, () => {
      settings.sort = columns[sorting.sort]!.id;
      settings.ascending = sorting.ascending;
      state.page = 0;
      refresh();
    });
  table.table.classList.add('deps-advisory-table');
  const tableWrap = scrollableTable(table.table, 'Advisories');
  const result = element('p', 'fx-note fx-results');
  result.setAttribute('aria-live', 'polite');
  const pages = navigationButtons('Advisory pages', () => { state.page--; refresh(); }, () => { state.page++; refresh(); });
  const pager = element('div', 'fx-pager');
  pager.append(result, pages.section);
  main.append(tools, tableWrap, pager);
  let aside = element('aside');
  split.append(aside);

  function refresh(): void {
    const list = sortAdvisories(filterAdvisories(all, state.query), columns[sorting.sort]!.id, sorting.ascending);
    markSort(table.headers, () => true, sorting);
    const pagesTotal = Math.ceil(list.length / pageSize);
    state.page = Math.min(state.page, Math.max(0, pagesTotal - 1));
    const first = state.page * pageSize;
    const visible = list.slice(first, first + pageSize);
    table.body.replaceChildren(...visible.map(row => {
      const line = element('tr');
      line.append(...columns.map(column => cell(column, row, packageLink)));
      return line;
    }));
    result.textContent = !list.length ? 'No advisories match this filter.'
      : list.length > pageSize ? `${count(first + 1)}–${count(first + visible.length)} of ${count(list.length)} advisories`
        : list.length !== all.length ? `${count(list.length)} of ${count(all.length)} advisories`
          : list.length === 1 ? '1 advisory' : `${count(list.length)} advisories`;
    tableWrap.hidden = list.length === 0;
    pages.section.hidden = list.length <= pageSize;
    pages.update(state.page, pagesTotal);
    const next = advisoryTotalsPanel(list, inventory.inputs, counts);
    aside.replaceWith(next);
    aside = next;
  }

  search.input.addEventListener('input', () => {
    state.query = search.input.value;
    state.page = 0;
    // The URL follows the search, without a new history entry per keystroke.
    history.replaceState(history.state, '', links({ page: 'dependencies', view: 'advisories', query: state.query.trim() }));
    refresh();
  });
  refresh();
  return split;
}
