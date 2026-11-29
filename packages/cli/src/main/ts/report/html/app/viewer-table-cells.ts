import type { ColumnSettings, MetricColumn } from './viewer-columns.js';
import { basename, count, element, link, parentPath } from './viewer-dom.js';
import { duplicationContext } from './viewer-file-figures.js';
import { isLockfile, languageColor, languageOf } from './viewer-languages.js';
import type { Directory, Metrics } from './viewer-inspection.js';
import type { Group, Row, RowKind } from './viewer-table-rows.js';
import { partialNote } from './viewer-totals.js';

export interface RowContext {
  readonly group: Group;
  readonly columns: readonly MetricColumn[];
  readonly linkTo: (options?: { directory?: string; file?: string }) => string;
  readonly selected?: string | undefined;
}

const icons: Record<RowKind, string> = { file: 'fx-file-icon', folder: 'fx-folder-icon', component: 'fx-component-icon' };

/** In the flat list the folder is context and the file name is the subject; a long folder wraps after a slash. */
function flatLabel(path: string): HTMLElement {
  const slash = path.lastIndexOf('/');
  const label = element('span', 'fx-entry-label');
  if (slash >= 0) {
    const folder = element('span', 'fx-entry-folder');
    for (const part of path.slice(0, slash + 1).split(/(?<=\/)/)) folder.append(part, element('wbr'));
    label.append(folder);
  }
  label.append(element('span', 'fx-entry-name', path.slice(slash + 1)));
  return label;
}

/** A component opens as a filter where it can; the files no component holds are only a label. */
function componentAnchor(path: string, open?: () => void): HTMLElement {
  if (!open) return element('span', 'fx-entry fx-entry-muted', path);
  return Object.assign(element('button', 'fx-entry fx-entry-button', path), { type: 'button' as const, onclick: open });
}

function entryAnchor(row: Row, context: RowContext, flat: boolean, open?: () => void): HTMLElement {
  const { entry, kind } = row;
  if (kind === 'component') return componentAnchor(entry.path, open);
  const target = kind === 'folder' ? { directory: entry.path } : { directory: parentPath(entry.path), file: entry.path };
  const anchor = link(context.linkTo(target), flat ? '' : basename(entry.path), 'fx-entry');
  if (flat) anchor.append(flatLabel(entry.path));
  return anchor;
}

function entryIcon(row: Row): HTMLElement {
  const icon = element('span', icons[row.kind]);
  icon.setAttribute('aria-hidden', 'true');
  if (row.kind === 'file') icon.style.color = isLockfile(row.entry.path) ? 'var(--lockfile)' : languageColor(languageOf(row.entry));
  return icon;
}

function cell(entry: Metrics, column: MetricColumn, files: readonly Metrics[] | undefined): HTMLTableCellElement {
  const result = element('td', 'numeric', column.display(entry));
  if (column.value(entry) === 0) result.classList.add('fx-zero');
  if (column.label === 'Duplication') result.title = duplicationContext(entry) ?? '';
  const partial = files && column.present ? partialNote(files, column.present) : undefined;
  if (partial) {
    result.classList.add('fx-partial');
    result.title = partial;
  }
  return result;
}

/** One row of the Metrics table: its name, with what it is and how many files it holds, then its figures. */
export function metricsRow(row: Row, context: RowContext, open?: () => void): HTMLTableRowElement {
  const { entry, kind } = row;
  const result = element('tr');
  const name = element('th', 'fx-path-column');
  name.scope = 'row';
  const anchor = entryAnchor(row, context, kind === 'file' && context.group !== 'folders', open);
  anchor.prepend(entryIcon(row));
  if (kind !== 'component') anchor.setAttribute('title', entry.path);
  if (entry.path === context.selected) {
    anchor.setAttribute('aria-current', 'true');
    result.dataset.selected = '';
  }
  name.append(anchor);
  if (kind === 'file' && isLockfile(entry.path)) name.append(element('span', 'fx-entry-tag', 'Lockfile'));
  if (kind !== 'file' && 'files' in entry) name.append(element('span', 'fx-entry-count', count((entry as Directory).files)));
  result.append(name, ...context.columns.map(column => cell(entry, column, row.files)));
  return result;
}

function counted(total: number, one: string, many: string): string {
  return total ? `${count(total)} ${total === 1 ? one : many}` : '';
}

/** Names a list as people say it: "a, b and c". */
export function spokenList(parts: readonly string[]): string {
  return [parts.slice(0, -1).join(', '), parts.at(-1)].filter(Boolean).join(' and ');
}

/** The fold at the end of the list: how many entries no plugin read, opening and closing in place. */
export function unreadRow(entries: readonly Row[], span: number, expanded: boolean, toggle: () => void): HTMLTableRowElement {
  const lockfiles = entries.filter(row => row.kind === 'file' && isLockfile(row.entry.path)).length;
  const files = entries.filter(row => row.kind === 'file').length - lockfiles;
  const folders = entries.length - files - lockfiles;
  const parts = [counted(lockfiles, 'lockfile', 'lockfiles'), counted(files, 'file', 'files'), counted(folders, 'folder', 'folders')]
    .filter(Boolean);
  const row = element('tr', 'fx-unread');
  const holder = element('td');
  holder.colSpan = span;
  const button = element('button', 'fx-unread-toggle', `${spokenList(parts)} ignored`);
  button.type = 'button';
  button.setAttribute('aria-expanded', String(expanded));
  button.addEventListener('click', toggle);
  holder.append(button);
  row.append(holder);
  return row;
}

/** What a sortable column says in its header: its name, the way its first click sorts, and whether it holds figures. */
export interface SortableColumn {
  readonly label: string;
  readonly ascending?: boolean | undefined;
  /** Figures align right; every column after the first holds them unless it says otherwise. */
  readonly numeric?: boolean | undefined;
}

type SortSettings = Pick<ColumnSettings, 'sort' | 'ascending'>;

/** The table with a sort button per column; a click on the sorted column reverses it. */
export function sortableTable(columns: readonly SortableColumn[], settings: SortSettings, sorted: () => void) {
  const table = element('table', 'fx-table');
  const header = element('tr');
  const thead = element('thead');
  const body = element('tbody');
  const headers = columns.map(({ label, numeric }, index) => {
    const th = element('th', numeric ?? index > 0 ? 'numeric' : '');
    th.scope = 'col';
    const sort = element('button', 'fx-sort', label);
    sort.type = 'button';
    sort.addEventListener('click', () => {
      settings.ascending = settings.sort === index ? !settings.ascending : index === 0 || (columns[index]!.ascending ?? false);
      settings.sort = index;
      sorted();
    });
    th.append(sort);
    header.append(th);
    return th;
  });
  thead.append(header);
  table.append(thead, body);
  return { table, headers, body };
}

/** Shows the chosen columns' headers and marks the one the table is sorted by. */
export function markSort(headers: readonly HTMLTableCellElement[], isVisible: (index: number) => boolean, settings: SortSettings): void {
  headers.forEach((th, index) => {
    th.hidden = !isVisible(index);
    if (index === settings.sort) th.setAttribute('aria-sort', settings.ascending ? 'ascending' : 'descending');
    else th.removeAttribute('aria-sort');
  });
}
