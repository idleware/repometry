import { collator, count, element } from './viewer-dom.js';

export function searchField(text: string, placeholder: string) {
  const label = element('label', 'fx-field');
  label.append(element('span', 'fx-field-text', text));
  const input = element('input');
  input.type = 'search';
  input.placeholder = placeholder;
  input.spellcheck = false;
  label.append(input);
  return { label, input };
}

/** Two or three exclusive views as one segmented switch; the pressed segment is the current view. */
export function segmented(text: string, options: readonly (readonly [string, string])[], selected: string, change: (value: string) => void): HTMLElement {
  const group = element('div', 'fx-segmented');
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', text);
  const buttons = options.map(([value, name]) => {
    const button = element('button', '', name);
    button.type = 'button';
    button.setAttribute('aria-pressed', String(value === selected));
    button.addEventListener('click', () => {
      for (const other of buttons) other.setAttribute('aria-pressed', String(other === button));
      change(value);
    });
    return button;
  });
  group.append(...buttons);
  return group;
}

/** Presses the segment with this name, as a click on it would look, without running its change. */
export function pressSegment(group: HTMLElement, name: string): void {
  group.querySelectorAll('button').forEach(button => button.setAttribute('aria-pressed', String(button.textContent === name)));
}

/** A details menu that closes on a click elsewhere or on Escape, as a menu does. */
export function dismissible(menu: HTMLDetailsElement): void {
  const close = (event: Event) => {
    const key = event instanceof KeyboardEvent;
    if (key ? event.key !== 'Escape' : menu.contains(event.target as Node)) return;
    if (menu.open && key) menu.querySelector('summary')?.focus();
    menu.open = false;
  };
  menu.addEventListener('toggle', () => {
    const listen = menu.open ? document.addEventListener.bind(document) : document.removeEventListener.bind(document);
    listen('pointerdown', close, true);
    listen('keydown', close);
  });
}

/** What a multiple choice's button says: all, up to two names, or how many are chosen. */
export function chosenLabel(chosen: readonly string[], all: string, plural: string): string {
  if (chosen.length === 0) return all;
  // Two choices read by name, so a filtered view says what it holds; more read as a count.
  return chosen.length <= 2 ? chosen.join(', ') : `${chosen.length} ${plural}`;
}

/** What a multiple choice is called, what it says with nothing ticked, and what it counts with many. */
export interface ChoiceNames {
  readonly text: string;
  readonly all: string;
  readonly plural: string;
  /** What the button says for the ticked values, where the names alone would not say enough. */
  readonly label?: (values: readonly string[]) => string;
}

/** An option: its value, its name and how many it holds. */
export type ChoiceOption = readonly [string, string, number];

/**
 * A dropdown of checkboxes: none ticked means all. The button names what is chosen, so the filter reads at a glance;
 * each option carries its count, and headings between them divide the list into sections. It hides itself when there
 * is nothing to choose between.
 */
export function multiChoice({ text, all, plural, label: describe }: ChoiceNames, entries: readonly (ChoiceOption | HTMLElement)[],
  change: () => void, initial: Iterable<string> = []): { element: HTMLDetailsElement; values: Set<string> } {
  const options = entries.filter((entry): entry is ChoiceOption => Array.isArray(entry));
  const offered = new Set(options.map(([value]) => value));
  const values = new Set([...initial].filter(value => offered.has(value)));
  const menu = element('details', 'fx-columns fx-multi');
  menu.hidden = options.length < 2;
  const summary = element('summary', '', all);
  summary.setAttribute('aria-label', `${text}: ${all}`);
  const list = element('div', 'fx-column-toggles');
  list.setAttribute('role', 'group');
  list.setAttribute('aria-label', text);
  function label(): void {
    const ticked = options.filter(([value]) => values.has(value));
    const chosen = ticked.map(([, name]) => name);
    summary.textContent = describe ? describe(ticked.map(([value]) => value)) : chosenLabel(chosen, all, plural);
    summary.title = chosen.join(', ');
    summary.setAttribute('aria-label', `${text}: ${chosen.length ? chosen.join(', ') : all}`);
    menu.classList.toggle('fx-multi-active', chosen.length > 0);
  }
  for (const entry of entries) {
    if (!Array.isArray(entry)) {
      list.append(entry as HTMLElement);
      continue;
    }
    const [value, name, total] = entry as ChoiceOption;
    const row = element('label', 'fx-column-toggle');
    const box = element('input');
    box.type = 'checkbox';
    box.value = value;
    box.checked = values.has(value);
    box.addEventListener('change', () => {
      if (box.checked) values.add(value);
      else values.delete(value);
      label();
      change();
    });
    row.append(box, element('span', 'fx-multi-name', name), element('span', 'fx-multi-count', total.toLocaleString()));
    list.append(row);
  }
  menu.append(summary, list);
  dismissible(menu);
  label();
  return { element: menu, values };
}

export function choice(text: string, options: readonly (readonly [string, string])[], selected: string) {
  const label = element('label', 'fx-field');
  label.append(element('span', 'fx-field-text', text));
  const select = element('select');
  for (const [value, name] of options) {
    const option = element('option', '', name);
    option.value = value;
    select.append(option);
  }
  select.value = selected;
  label.append(select);
  return { label, select };
}

/** A select's options: the catch-all first, then each distinct value by its label. */
export function choices<T extends string>(first: string, values: readonly T[], labels?: Readonly<Partial<Record<T, string>>>): [string, string][] {
  const unique = [...new Set(values)].map<[string, string]>(value => [value, labels?.[value] ?? value]);
  return [['', first], ...unique.sort((a, b) => collator.compare(a[1], b[1]))];
}

export function navigationButtons(label: string, previous: () => void, next: () => void) {
  const section = element('nav', 'fx-page-buttons');
  section.setAttribute('aria-label', label);
  const back = element('button', 'button', 'Previous');
  const forward = element('button', 'button', 'Next');
  back.type = forward.type = 'button';
  back.addEventListener('click', previous);
  forward.addEventListener('click', next);
  const pageLabel = element('span', 'fx-note');
  pageLabel.setAttribute('aria-live', 'polite');
  section.append(back, pageLabel, forward);
  return { section, update: (page: number, pages: number) => {
    // One page needs no buttons.
    section.hidden = pages <= 1;
    back.disabled = page === 0;
    forward.disabled = page + 1 >= pages;
    pageLabel.textContent = `${count(page + 1)} of ${count(pages)}`;
  } };
}

/** A paged list's state: its buttons, the page they move, rendered again on each move, and the line that counts the list. */
export function pager(label: string, render: () => void) {
  const state = { page: 0 };
  const buttons = navigationButtons(label, () => { state.page--; render(); }, () => { state.page++; render(); });
  const result = element('p', 'fx-note fx-results');
  result.setAttribute('aria-live', 'polite');
  return Object.assign(state, buttons, {
    result,
    /** The rows of the page in view, which stays within the list as it shrinks; the buttons follow. */
    slice<T>(rows: readonly T[], size: number): T[] {
      const pages = Math.ceil(rows.length / size);
      state.page = Math.min(state.page, Math.max(0, pages - 1));
      buttons.update(state.page, pages);
      return rows.slice(state.page * size, (state.page + 1) * size);
    },
    /** The count stands with the page buttons, under the table it counts. */
    footer(): HTMLElement {
      const bar = element('div', 'fx-pager');
      bar.append(result, buttons.section);
      return bar;
    },
  });
}
