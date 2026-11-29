import { dismissible } from './viewer-controls.js';
import { count, element } from './viewer-dom.js';
import { coverageRatio, coverageText, duplicationRatio, duplicationText, effortText } from './viewer-file-figures.js';
import { sized } from './viewer-languages.js';
import type { Directory, Metrics } from './viewer-inspection.js';
import { coverageKinds, localValue, measured } from './viewer-inspection.js';
import { firstSortAscending, format } from './viewer-metric-format.js';
import type { MetricSpec } from './viewer-metric-registry.js';
import { labelOf, pluginMetrics, size } from './viewer-metrics.js';

/** What a scope holds that decides which columns open by default. */
export interface ColumnScope {
  readonly ignored: boolean;
  readonly sized: boolean;
}

export interface MetricColumn {
  readonly label: string;
  value(entry: Metrics): string | number | null;
  display(entry: Metrics): string;
  available?(directory?: Directory): boolean;
  /** On unless it says otherwise, given what the scope holds: files no plugin read, and whether every file has a size. */
  defaultVisible?(directory: Directory | undefined, scope: ColumnScope): boolean;
  /** The first click sorts this way: worst first. Repometry's own columns open descending. */
  readonly ascending?: boolean;
  /** Whether a file carries the measure, so a total over files that do not all carry it reads as partial. */
  present?(entry: Metrics): boolean;
}

export type Columns = readonly [MetricColumn, ...MetricColumn[]];

type Quality = NonNullable<Metrics['quality']>;

/** A column of counts, shown with a dash where the file has none. */
function counted(label: string, read: (entry: Metrics) => number | null | undefined, extra: Partial<MetricColumn> = {}): MetricColumn {
  return { label, value: entry => read(entry) ?? null, display: entry => count(read(entry)), present: entry => read(entry) != null, ...extra };
}

/** Offered where the folder's totals have this quality measure. */
function hasQuality(key: keyof Quality): (directory?: Directory) => boolean {
  return directory => directory?.quality?.[key] !== undefined;
}

const hidden = () => false;

const builtinColumns: Columns = [
  { label: 'Path', value: entry => entry.path, display: entry => entry.path },
  counted(labelOf('code-lines'), entry => entry.quality?.codeLines, { available: hasQuality('codeLines') }),
  // Ignored files have physical lines only: where there are some and no sizes, the language bar weighs in physical
  // lines, and this column shows the numbers behind it. With sizes, the Size column does.
  counted(labelOf('lines'), entry => entry.lines,
    { defaultVisible: (directory, scope) => (scope.ignored && !scope.sized) || !hasQuality('codeLines')(directory) }),
  { label: 'Size', value: entry => entry.bytes ?? null, display: entry => size(entry.bytes),
    available: directory => directory?.bytes !== undefined, defaultVisible: (_, scope) => scope.sized },
  counted('Functions', entry => entry.functions, { defaultVisible: hidden }),
  // A file measured without functions has no peak, and is measured all the same.
  counted(labelOf('complexity'), entry => entry.complexity?.maximum, { present: entry => entry.complexity != null }),
  counted(labelOf('cognitive'), entry => entry.quality?.cognitiveComplexity, { available: hasQuality('cognitiveComplexity') }),
  { label: labelOf('coverage'), value: coverageRatio, display: coverageText, available: directory => !directory || coverageRatio(directory) !== null },
  { label: 'Duplication', value: duplicationRatio, display: duplicationText, available: hasQuality('duplication'),
    present: entry => entry.quality?.duplication !== undefined },
  { label: labelOf('effort'), value: entry => entry.quality?.maintainability?.effortMinutes ?? null,
    display: entry => effortText(entry.quality?.maintainability?.effortMinutes), available: hasQuality('maintainability'),
    present: entry => entry.quality?.maintainability !== undefined },
  counted('Git changes', entry => entry.quality?.churn, { available: hasQuality('churn'), defaultVisible: hidden }),
  counted('Diagnostics', entry => entry.diagnosticCount, { defaultVisible: hidden }),
];

/** Registry metrics as Metrics columns, in the order the history lists them. */
function pluginColumns(specs: readonly MetricSpec[]): MetricColumn[] {
  return specs.map(spec => ({
    label: spec.short,
    value: entry => localValue(entry, spec),
    display: entry => format(spec, localValue(entry, spec)),
    available: () => measured(spec.descriptor),
    defaultVisible: () => spec.column,
    ascending: firstSortAscending(spec),
    // A ratio is no sum: a file without branches has no branch coverage, and the folder's ratio is complete.
    ...spec.descriptor.unit === 'ratio' ? {} : { present: (entry: Metrics) => localValue(entry, spec) !== null },
  }));
}

/**
 * The table's columns. The other coverage kinds sit beside line coverage; every other registry metric follows
 * Repometry's own columns, except the counts a ratio is made of, which read through the ratio as line coverage's do.
 */
export function tableColumns(): Columns {
  const kinds = coverageKinds();
  const afterCoverage = builtinColumns.findIndex(column => column.label === labelOf('coverage')) + 1;
  const others = pluginMetrics().filter(spec => spec.descriptor.scope === 'file' && !spec.ratioPart && !kinds.includes(spec));
  return [builtinColumns[0], ...builtinColumns.slice(1, afterCoverage), ...pluginColumns(kinds), ...builtinColumns.slice(afterCoverage),
    ...pluginColumns(others)];
}

export interface ColumnSettings {
  sort: number;
  ascending: boolean;
  readonly columns: Map<number, boolean>;
}

/** The Columns dropdown, empty: its toggles go in the list it returns. */
export function columnsDropdown(): { menu: HTMLDetailsElement; toggles: HTMLElement } {
  const menu = element('details', 'fx-columns');
  const toggles = element('div', 'fx-column-toggles');
  menu.append(element('summary', '', 'Columns'), toggles);
  dismissible(menu);
  return { menu, toggles };
}

/**
 * A column's checkbox in the Columns menu. A column nothing here can fill stays listed, switched off and greyed, with
 * the reason under its name, so the menu says what the report could show.
 */
export function columnToggle(name: string, checked: boolean, change: (checked: boolean) => void, unavailable?: string) {
  const label = element('label', 'fx-column-toggle', name);
  const toggle = element('input');
  toggle.type = 'checkbox';
  toggle.checked = checked && !unavailable;
  toggle.disabled = Boolean(unavailable);
  toggle.addEventListener('change', () => change(toggle.checked));
  label.prepend(toggle);
  if (unavailable) {
    label.classList.add('fx-column-unavailable');
    label.title = unavailable;
    label.append(element('span', 'fx-column-reason', unavailable));
  }
  return { label, toggle };
}

/**
 * The Columns menu: a checkbox per column the scope can show, each remembered once changed. The path always shows;
 * a sort by a column that is hidden falls back to it.
 */
export function columnMenu(columns: Columns, settings: ColumnSettings, scope: { readonly totals: Directory; readonly files: readonly Metrics[] },
  change: () => void) {
  const { menu, toggles } = columnsDropdown();
  const isVisible = (index: number) => index === 0 || Boolean(toggles.querySelector<HTMLInputElement>(`[value="${index}"]`)?.checked);
  const keepSort = () => {
    if (isVisible(settings.sort)) return;
    settings.sort = 0;
    settings.ascending = true;
  };
  const opens = { ignored: scope.files.some(entry => entry.analysed === false), sized: sized(scope.files) };
  columns.forEach((column, index) => {
    if (index === 0 || column.available?.(scope.totals) === false) return;
    const { label, toggle } = columnToggle(column.label, settings.columns.get(index) ?? column.defaultVisible?.(scope.totals, opens) ?? true, checked => {
      settings.columns.set(index, checked);
      keepSort();
      change();
    });
    toggle.value = String(index);
    toggles.append(label);
  });
  keepSort();
  return { menu, isVisible };
}
