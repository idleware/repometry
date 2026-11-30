// The Dependencies page: the inspection's packages as a table with a search, a view switch, groups and columns, as on Metrics.
import type { InspectionDetails } from '../../json/wire/inspection-details-model.js';
import { columnsDropdown, columnToggle } from './viewer-columns.js';
import { multiChoice, navigationButtons, searchField, segmented } from './viewer-controls.js';
import { offersAdvisories } from './viewer-advisory-rows.js';
import { advisoriesView, viewSwitch } from './viewer-dependency-advisories.js';
import { emptyDependencies, packagePanel, totalsPanel } from './viewer-dependency-aside.js';
import type { Links } from './viewer-dependency-aside.js';
import { dependencyColumns } from './viewer-dependency-cells.js';
import type { DependencyColumn } from './viewer-dependency-cells.js';
import { dependencyRows, ecosystemOf, filterRows, findRow, groupOptions, groupsLabel, recordsDirect, sharedName, showOptions,
  unlabelled } from './viewer-dependency-rows.js';
import type { ColumnId, DependencyCounts, DependencyInventory, DependencyRow, Show } from './viewer-dependency-rows.js';
import { collator, count, element, link, quantity, scrollableTable } from './viewer-dom.js';
import { pageSize } from './viewer-inspection.js';
import { splitter } from './viewer-layout.js';
import { markSort, sortableTable, spokenList } from './viewer-table-cells.js';

/** What the page shows at a commit: the URL's search, view and package. */
export interface DependencyRoute {
  readonly query?: string | undefined;
  readonly show?: Show | undefined;
  readonly package?: string | undefined;
  readonly lockfile?: string | undefined;
  /** The Advisories view instead of the package list, where the page offers it. */
  readonly view?: string | undefined;
}

/**
 * The reader's choices while the viewer stays open, from commit to commit: the sort, the columns and the groups.
 * They stay out of the URL and out of storage, as the Metrics page's columns do.
 */
const settings = { sort: 0, ascending: true, columns: new Map<ColumnId, boolean>(), groups: new Set<string>() };

/** Each inspection's rows, made once: the inventory may be shared, the findings are the inspection's own. */
const rowCache = new WeakMap<InspectionDetails, { readonly inventory: DependencyInventory; readonly rows: readonly DependencyRow[] }>();

function rowsOf(details: InspectionDetails, inventory: DependencyInventory): readonly DependencyRow[] {
  const known = rowCache.get(details);
  if (known?.inventory === inventory) return known.rows;
  const rows = dependencyRows(inventory, details.findings);
  rowCache.set(details, { inventory, rows });
  return rows;
}

/** A package's name as the Metrics list names a file: the scope as context, the name as the subject. */
function packageLabel(name: string): HTMLElement {
  const label = element('span', 'fx-entry-label');
  const slash = name.lastIndexOf('/');
  if (slash > 0) label.append(element('span', 'fx-entry-folder', name.slice(0, slash + 1)));
  label.append(element('span', 'fx-entry-name', name.slice(slash + 1)));
  return label;
}

function tableRow(row: DependencyRow, columns: readonly DependencyColumn[], shown: readonly DependencyColumn[], target: string,
  selected: boolean, several: boolean): HTMLTableRowElement {
  const result = element('tr');
  const name = element('th', 'fx-path-column');
  name.scope = 'row';
  const anchor = link(target, '', 'fx-entry');
  anchor.append(packageLabel(row.item.name));
  if (selected) {
    anchor.setAttribute('aria-current', 'true');
    result.dataset.selected = '';
  }
  name.append(anchor);
  // A lockfile fact shows as a tag on the name only while its own column is off.
  for (const column of columns) {
    const tag = !shown.includes(column) && column.tag?.(row);
    if (tag) name.append(element('span', 'fx-entry-tag', tag));
  }
  // With several lockfiles, the package's own one sits under its name, as the Overview lists it, unless its column is on.
  if (several && !shown.some(column => column.id === 'lockfile')) name.append(element('span', 'deps-name-lockfile', row.input.path));
  result.append(name, ...shown.map(column => {
    const cell = element('td', column.numeric ? 'numeric' : '');
    cell.append(column.cell(row));
    return cell;
  }));
  return result;
}

/** The groups filter: the Issues page's dropdown, a section per lockfile, since each package manager has its own labels. */
function groupFilter(inventory: DependencyInventory, change: () => void) {
  const options = groupOptions(inventory.inputs);
  const several = inventory.inputs.length > 1;
  const byKey = new Map(options.map(option => [option.key, option]));
  const entries = inventory.inputs.flatMap(input => {
    const own = options.filter(option => option.input === input).map(option => [option.key, option.label || unlabelled, option.count] as const);
    if (!several || !own.length) return own;
    const head = element('div', 'deps-groups-head');
    const ecosystem = ecosystemOf(input);
    head.append(element('code', '', input.path), ...ecosystem ? [element('span', '', ecosystem)] : []);
    return [head, ...own];
  });
  const filter = multiChoice({ text: 'Groups', all: 'All groups', plural: 'groups',
    label: values => groupsLabel(values.map(key => byKey.get(key)!), several) }, entries, () => {
    settings.groups = filter.values;
    change();
  }, settings.groups);
  filter.element.classList.add('deps-groups');
  return filter;
}

/**
 * The note under the table: the lockfiles this inspection has no dependency links for. It states the inspection, never
 * the format, since an inspection made before the links were read looks the same as a lockfile without them.
 */
function linksNote(inventory: DependencyInventory): string {
  const unlinked = inventory.inputs.filter(input => !input.facts.includes('edges')).map(input => input.path);
  return unlinked.length ? `This inspection has no dependency links for ${spokenList(unlinked)}.` : '';
}

/**
 * The Dependencies page for an inspection's inventory; links keep the page's commit. The summary's counts at the commit
 * say whether its advisories were checked, which the totals' note reports and which offers the Advisories view.
 */
export function dependenciesView(details: InspectionDetails, inventory: DependencyInventory, route: DependencyRoute, links: Links,
  counts?: DependencyCounts): HTMLElement {
  const view = element('div', 'fx-view');
  if (!inventory.inputs.length) {
    view.append(emptyDependencies(counts));
    return view;
  }
  const rows = rowsOf(details, inventory);
  // The Advisories view exists only where the advisories were checked and some package has one.
  const advisories = offersAdvisories(counts, inventory);
  if (advisories && route.view === 'advisories') {
    view.append(advisoriesView(rows, inventory, route.query ?? '', links, counts));
    return view;
  }
  const directKnown = inventory.inputs.some(recordsDirect);
  const state = { query: route.query ?? '', show: route.show === 'direct' && !directKnown ? undefined : route.show, page: 0 };
  const selected = findRow(rows, route.package, route.lockfile);
  const pageLink = (options: { package?: string; lockfile?: string } = {}) =>
    links({ page: 'dependencies', query: state.query.trim(), show: state.show, ...options });
  const rowLink = (row: DependencyRow) => pageLink({ package: row.item.name, ...sharedName(rows, row) ? { lockfile: row.input.path } : {} });

  const split = element('div', 'fx-split');
  const main = element('div', 'fx-main');
  split.append(main, splitter(split));
  view.append(split);

  const search = searchField('Filter packages', 'Filter by package, version or license');
  search.label.classList.add('fx-field-bare');
  search.input.value = state.query;
  // Without a lockfile that records directness there is no Direct segment; the note under the table says why.
  const modes = segmented('Show', showOptions(inventory.inputs), state.show ?? '', value => {
    state.show = (value || undefined) as Show | undefined;
    restart();
  });
  const groups = groupFilter(inventory, () => restart());
  const columns = dependencyColumns(inventory.inputs,
    advisories ? row => links({ page: 'dependencies', view: 'advisories', query: row.item.name }) : undefined);
  const isShown = (column: DependencyColumn) => settings.columns.get(column.id) ?? column.on;
  const { menu, toggles } = columnsDropdown();
  for (const column of columns) {
    toggles.append(columnToggle(column.label, isShown(column), checked => {
      settings.columns.set(column.id, checked);
      if (!checked && settings.sort === columns.indexOf(column) + 1) settings.sort = 0;
      refresh();
    }).label);
  }
  const tools = element('div', 'fx-tools fx-metrics-tools');
  tools.append(...advisories ? [viewSwitch(false, links)] : [], search.label, modes, groups.element, menu);

  const table = sortableTable([{ label: 'Package' }, ...columns.map(column => ({ label: column.label, numeric: column.numeric ?? false, ascending: true }))],
    settings, () => {
      state.page = 0;
      refresh();
    });
  const tableWrap = scrollableTable(table.table, 'Dependencies');
  const result = element('p', 'fx-note fx-results');
  result.setAttribute('aria-live', 'polite');
  const pages = navigationButtons('Package pages', () => { state.page--; refresh(); }, () => { state.page++; refresh(); });
  const pager = element('div', 'fx-pager');
  pager.append(result, pages.section);
  const note = element('p', 'fx-note', linksNote(inventory));
  note.hidden = !note.textContent;
  main.append(tools, tableWrap, pager, note);
  let aside = element('aside');
  split.append(aside);

  /** The URL follows the search and the view, without a new history entry per keystroke. */
  function remember(): void {
    history.replaceState(history.state, '', pageLink(selected ? { package: route.package!, ...route.lockfile ? { lockfile: route.lockfile } : {} } : {}));
  }

  function restart(): void {
    state.page = 0;
    remember();
    refresh();
  }

  function sorted(list: DependencyRow[]): DependencyRow[] {
    const column = columns[settings.sort - 1];
    if (!column) return settings.ascending ? list : list.reverse();
    const direction = settings.ascending ? 1 : -1;
    return list.sort((a, b) => {
      const left = column.sort(a);
      const right = column.sort(b);
      const order = typeof left === 'number' && typeof right === 'number' ? left - right : collator.compare(String(left), String(right));
      return order * direction || collator.compare(a.item.name, b.item.name);
    });
  }

  function listed(): DependencyRow[] {
    return sorted(filterRows(rows, { show: state.show, query: state.query, groups: settings.groups }));
  }

  function refresh(): void {
    const list = listed();
    const shown = columns.filter(isShown);
    markSort(table.headers, index => index === 0 || isShown(columns[index - 1]!), settings);
    const pagesTotal = Math.ceil(list.length / pageSize);
    state.page = Math.min(state.page, Math.max(0, pagesTotal - 1));
    const first = state.page * pageSize;
    const visible = list.slice(first, first + pageSize);
    table.body.replaceChildren(...visible.map(row => tableRow(row, columns, shown, rowLink(row), row === selected, inventory.inputs.length > 1)));
    const filtering = list.length !== rows.length;
    result.textContent = !list.length ? 'No packages match these filters.'
      : list.length > pageSize ? `${count(first + 1)}–${count(first + visible.length)} of ${quantity(list.length, 'package')}`
        : filtering ? `${quantity(list.length, 'package')} of ${count(rows.length)}` : quantity(list.length, 'package');
    tableWrap.hidden = list.length === 0;
    pages.section.hidden = list.length <= pageSize;
    pages.update(state.page, pagesTotal);
    const next = selected ? packagePanel(selected, links, pageLink()) : totalsPanel(list, inventory.inputs, links, counts);
    aside.replaceWith(next);
    aside = next;
  }

  search.input.addEventListener('input', () => {
    state.query = search.input.value;
    restart();
  });
  // A chosen package opens on the page of the list that holds it.
  if (selected) {
    const index = listed().indexOf(selected);
    if (index > 0) state.page = Math.floor(index / pageSize);
  }
  refresh();
  return view;
}
