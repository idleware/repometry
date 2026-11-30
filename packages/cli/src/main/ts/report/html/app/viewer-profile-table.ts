// A list that may run to tens of thousands of rows, as a profile's rules and patterns do in a monorepo.
import { multiChoice, pager, searchField } from './viewer-controls.js';
import { compareValues, count, element, tallied } from './viewer-dom.js';
import { pageSize } from './viewer-inspection.js';
import { markSort, sortableTable } from './viewer-table-cells.js';

export interface Column<T> {
  readonly label: string;
  readonly numeric?: boolean;
  readonly cell: (row: T) => Node | string;
  readonly sort: (row: T) => string | number;
}

export interface TableSpec<T> {
  readonly label: string;
  readonly noun: readonly [string, string];
  readonly rows: readonly T[];
  readonly columns: readonly Column<T>[];
  readonly search: (row: T) => string;
  readonly facet?: { readonly text: string; readonly all: string; readonly plural: string; readonly key: (row: T) => string };
  readonly empty: string;
  /** Search and filter even while the list is short: the rules grow with every plugin and stack. */
  readonly controls?: boolean;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Orders by a column: numbers by value, anything else as people read it. */
function byColumn<T>(sort: (row: T) => string | number, ascending: boolean): (a: T, b: T) => number {
  const direction = ascending ? 1 : -1;
  return (a, b) => direction * compareValues(sort(a), sort(b), collator);
}

/** The count beside the page buttons, as in Metrics: the page's range, how many the search kept, or how many there are. */
export function tableSummary(noun: readonly [string, string], shown: number, total: number, first: number, visible: number): string {
  const [one, many] = noun;
  if (shown === 0) return `No ${many} match.`;
  if (shown > pageSize) return `${count(first + 1)}–${count(first + visible)} of ${count(shown)} ${many}`;
  if (shown !== total) return `${count(shown)} of ${count(total)} ${many}`;
  return `${count(shown)} ${shown === 1 ? one : many}`;
}

/** The facet's values with how many rows each has, by name. */
function facetOptions<T>(rows: readonly T[], key: (row: T) => string): (readonly [string, string, number])[] {
  return [...tallied(rows.map(key))].sort((a, b) => collator.compare(a[0], b[0])).map(([value, total]) => [value, value, total] as const);
}

function tableRow<T>(row: T, columns: readonly Column<T>[]): HTMLTableRowElement {
  const line = element('tr');
  for (const column of columns) {
    const cell = element('td', column.numeric ? 'numeric' : '');
    cell.append(column.cell(row));
    line.append(cell);
  }
  return line;
}

/**
 * A list searched, narrowed by one facet, sorted by any column, and paged, with the count beside the page buttons as
 * in Metrics. Only the page in view is built.
 */
export function pagedTable<T>(spec: TableSpec<T>): HTMLElement {
  const box = element('div', 'profile-table');
  if (!spec.rows.length) {
    box.append(element('p', 'detail', spec.empty));
    return box;
  }
  const haystacks = spec.rows.map(row => spec.search(row).toLowerCase());
  const state = { sort: -1, ascending: true };
  const pages = pager(`${spec.label} pages`, render);
  const reset = () => { pages.page = 0; render(); };
  const tools = element('div', 'fx-tools profile-table-tools');
  const search = searchField(`Search ${spec.noun[1]}`, `Search ${spec.noun[1]}`);
  search.label.classList.add('fx-field-bare');
  search.input.addEventListener('input', reset);
  const facet = spec.facet && multiChoice(spec.facet, facetOptions(spec.rows, spec.facet.key), reset);
  // A short list needs no controls: it is read at a glance.
  if (spec.controls || spec.rows.length > 10) tools.append(search.label);
  if (facet && !facet.element.hidden) tools.append(facet.element);

  // A first click sorts names from A and figures from the largest.
  const columns = spec.columns.map(column => ({ label: column.label, numeric: column.numeric ?? false, ascending: !column.numeric }));
  const { table, headers, body } = sortableTable(columns, state, reset);
  table.classList.add('profile-list');
  table.setAttribute('aria-label', spec.label);
  const frame = element('div', 'table-scroll fx-table-scroll');
  frame.append(table);
  if (tools.childElementCount) box.append(tools);
  box.append(frame, pages.footer());

  function selected(): T[] {
    const words = search.input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const chosen = facet ? facet.values : new Set<string>();
    const inFacet = (row: T) => chosen.size === 0 || chosen.has(spec.facet!.key(row));
    return spec.rows.filter((row, index) => inFacet(row) && words.every(word => haystacks[index]!.includes(word)));
  }

  function render(): void {
    const shown = selected();
    if (state.sort >= 0) shown.sort(byColumn(spec.columns[state.sort]!.sort, state.ascending));
    markSort(headers, () => true, state);
    const visible = pages.slice(shown, pageSize);
    body.replaceChildren(...visible.map(row => tableRow(row, spec.columns)));
    frame.hidden = shown.length === 0;
    pages.result.textContent = tableSummary(spec.noun, shown.length, spec.rows.length, pages.page * pageSize, visible.length);
  }
  render();
  return box;
}
