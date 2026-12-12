// The Dependencies page: the inspection's packages as a table with a search, a view switch, groups and columns, as on Metrics.
import type { InspectionDetails } from '../../json/wire/inspection-details-model.js';
import { columnsDropdown, columnToggle } from './viewer-columns.js';
import { multiChoice, pager, searchField, segmented } from './viewer-controls.js';
import { offersAdvisories } from './viewer-advisory-rows.js';
import { advisoriesView, viewSwitch } from './viewer-dependency-advisories.js';
import { emptyDependencies, packagePanel, totalsPanel } from './viewer-dependency-aside.js';
import type { Links } from './viewer-dependency-aside.js';
import { dependencyColumns } from './viewer-dependency-cells.js';
import type { DependencyColumn } from './viewer-dependency-cells.js';
import { dependencyRows, ecosystemOf, filterRows, findRow, groupOptions, groupsLabel, packageRoute, recordsDirect, showOptions,
  unlabelled } from './viewer-dependency-rows.js';
import type { ColumnId, DependencyCounts, DependencyInventory, DependencyRow, Show } from './viewer-dependency-rows.js';
import { collator, compareValues, count, element, link, quantity, scrollableTable } from './viewer-dom.js';
import { pageSize } from './viewer-inspection.js';
import { splitView } from './viewer-layout.js';
import { markSort, sortableTable, spokenList } from './viewer-table-cells.js';

/** What the page shows at a commit: the URL's search, view and package. */
export interface DependencyRoute {
  readonly query?: string | undefined;
  readonly show?: Show | undefined;
  readonly package?: string | undefined;
  readonly lockfile?: string | undefined;
  /** The package's lockfile line, where the same name and version is in that lockfile twice. */
  readonly line?: number | undefined;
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

/** What every row of one drawing of the table shares: its columns, those shown, and where a package's lockfile goes. */
interface RowLayout {
  readonly columns: readonly DependencyColumn[];
  readonly shown: readonly DependencyColumn[];
  /** With several lockfiles, the package's own one sits under its name, as the Overview lists it, unless its column is on. */
  readonly lockfileUnderName: boolean;
}

function tableRow(row: DependencyRow, { columns, shown, lockfileUnderName }: RowLayout, target: string, selected: boolean): HTMLTableRowElement {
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
  if (lockfileUnderName) name.append(element('span', 'deps-name-lockfile', row.input.path));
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
  const unlinked = inventory.inputs.filter(input => input.packages.length && !input.facts.includes('edges')).map(input => input.path);
  return unlinked.length ? `This inspection has no dependency links for ${spokenList(unlinked)}.` : '';
}

/**
 * What the inputs without packages say: a lockfile Repometry found but cannot read lists nothing, which is not the same
 * as a lockfile that lists no packages.
 */
function unlistedNote(inventory: DependencyInventory): string {
  const empty = inventory.inputs.filter(input => !input.packages.length);
  const unread = empty.filter(input => input.unverified).map(input => input.path);
  const none = empty.filter(input => !input.unverified).map(input => input.path);
  return [
    unread.length ? `Repometry does not read ${spokenList(unread)} yet, so ${unread.length > 1 ? 'their' : 'its'} packages are not listed.` : '',
    none.length ? `${spokenList(none)} ${none.length > 1 ? 'list' : 'lists'} no packages.` : '',
  ].filter(Boolean).join(' ');
}

/** How many packages the filters leave, and which of them this page of the list shows. */
function resultText(listed: number, total: number, first: number, visible: number): string {
  if (!listed) return 'No packages match these filters.';
  if (listed > pageSize) return `${count(first + 1)}–${count(first + visible)} of ${quantity(listed, 'package')}`;
  return listed === total ? quantity(listed, 'package') : `${quantity(listed, 'package')} of ${count(total)}`;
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
  // Without a package there is nothing to filter, sort or open: the page says why the list is empty instead.
  if (!rows.length) {
    view.append(emptyDependencies(counts, unlistedNote(inventory)));
    return view;
  }
  // The Advisories view exists only where the advisories were checked and some package has one.
  const advisories = offersAdvisories(counts, inventory);
  if (advisories && route.view === 'advisories') {
    view.append(advisoriesView(rows, inventory, route.query ?? '', links, counts));
    return view;
  }
  const directKnown = inventory.inputs.some(recordsDirect);
  const state = { query: route.query ?? '', show: route.show === 'direct' && !directKnown ? undefined : route.show };
  const selected = findRow(rows, route.package, route.lockfile, route.line);
  const pageLink = (options: { package?: string; lockfile?: string; line?: number } = {}) =>
    links({ page: 'dependencies', query: state.query.trim(), show: state.show, ...options });
  const rowLink = (row: DependencyRow) => pageLink(packageRoute(rows, row));

  const { split, main, showAside } = splitView();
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
      pages.page = 0;
      refresh();
    });
  const tableWrap = scrollableTable(table.table, 'Dependencies');
  const pages = pager('Package pages', refresh);
  const note = element('p', 'fx-note', [unlistedNote(inventory), linksNote(inventory)].filter(Boolean).join(' '));
  note.hidden = !note.textContent;
  main.append(tools, tableWrap, pages.footer(), note);

  function restart(): void {
    pages.page = 0;
    // The URL follows the search and the view, without a new history entry per keystroke.
    history.replaceState(history.state, '', pageLink(selected ? packageRoute(rows, selected) : {}));
    refresh();
  }

  function sorted(list: DependencyRow[]): DependencyRow[] {
    const column = columns[settings.sort - 1];
    if (!column) return settings.ascending ? list : list.reverse();
    const direction = settings.ascending ? 1 : -1;
    return list.sort((a, b) => compareValues(column.sort(a), column.sort(b)) * direction || collator.compare(a.item.name, b.item.name));
  }

  function listed(): DependencyRow[] {
    return sorted(filterRows(rows, { show: state.show, query: state.query, groups: settings.groups }));
  }

  function refresh(): void {
    const list = listed();
    const shown = columns.filter(isShown);
    markSort(table.headers, index => index === 0 || isShown(columns[index - 1]!), settings);
    const visible = pages.slice(list, pageSize);
    const first = pages.page * pageSize;
    const layout = { columns, shown, lockfileUnderName: inventory.inputs.length > 1 && !shown.some(column => column.id === 'lockfile') };
    table.body.replaceChildren(...visible.map(row => tableRow(row, layout, rowLink(row), row === selected)));
    pages.result.textContent = resultText(list.length, rows.length, first, visible.length);
    tableWrap.hidden = list.length === 0;
    showAside(selected ? packagePanel(selected, links, pageLink()) : totalsPanel(list, inventory.inputs, links, counts));
  }

  search.input.addEventListener('input', () => {
    state.query = search.input.value;
    restart();
  });
  // A chosen package opens on the page of the list that holds it.
  if (selected) {
    const index = listed().indexOf(selected);
    if (index > 0) pages.page = Math.floor(index / pageSize);
  }
  refresh();
  return view;
}
