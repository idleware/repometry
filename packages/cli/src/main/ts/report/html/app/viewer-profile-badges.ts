// The Profile page's sidebar: every README badge at once, each one picking the view below: its scale and both snippets.
import type { InspectionContext } from '../../json/wire/inspection-context-model.js';
import type { InspectionDetails } from '../../json/wire/inspection-details-model.js';
import type { PublicHistoryEntry } from '../../json/wire/public-history-model.js';
import type { QualitySummary } from '../../json/wire/domain-types.js';
import { copyIcon, copyOnClick } from './viewer-copy.js';
import { count, element } from './viewer-dom.js';
import { coverageGrade, securityGrades, securityRisks } from './viewer-metrics.js';

type Grade = (typeof securityGrades)[number];
type Name = 'repometry' | 'maintainability' | 'coverage' | 'security' | 'legal';

/** A grade letter and the range it stands for. */
type Step = readonly [Grade, string];

export interface Latest {
  readonly report: PublicHistoryEntry;
  readonly quality: QualitySummary | undefined;
  readonly context: InspectionContext | undefined;
}

interface Area {
  readonly name: Name;
  readonly label: string;
  /** The scale the badge grades by; the repometry badge has none of its own. */
  readonly steps: readonly Step[];
  /** The latest inspection's grade, where it was measured. */
  readonly grade: Grade | null;
  /** Why the badge reads a dash, when it does. */
  readonly missing: string;
}

/** The badge picked last, kept while the viewer stays open, out of the URL and out of storage. */
let picked: Name = 'repometry';

const findingSteps = securityGrades.map((grade, index) => [grade, securityRisks[index]!] as const);

/** The grade by the worst finding, as the core grades security and legal: F critical, D high, C medium, B anything else, A none. */
function findingGrade(counts: { readonly critical?: number; readonly high: number; readonly medium: number; readonly low: number;
  readonly unknown: number }): Grade {
  return counts.critical ? 'F' : counts.high ? 'D' : counts.medium ? 'C' : counts.low || counts.unknown ? 'B' : 'A';
}

/** The worst of the measured grades, as the repometry badge reads; null when none was measured. */
function lowest(grades: readonly (Grade | null)[]): Grade | null {
  const measured = grades.filter((grade): grade is Grade => grade !== null);
  return measured.length ? securityGrades[Math.max(...measured.map(grade => securityGrades.indexOf(grade)))]! : null;
}

function areas({ report, quality, context }: Latest): Area[] {
  const lines = report.lineCoverage;
  const chapters: Area[] = [
    { name: 'maintainability', label: 'Maintainability', steps: [['A', '<5%'], ['B', '<10%'], ['C', '<20%'], ['D', '<50%'], ['F', '50%+']],
      grade: quality?.maintainability?.grade ?? null, missing: 'This inspection could not be graded, so the badge reads a dash.' },
    { name: 'coverage', label: 'Coverage', steps: [['A', '90%+'], ['B', '80%+'], ['C', '70%+'], ['D', '60%+'], ['F', '<60%']],
      grade: lines && lines.total > 0 ? coverageGrade(lines.covered / lines.total) : null,
      missing: 'No coverage report, so the badge reads a dash.' },
    { name: 'security', label: 'Security', steps: findingSteps, grade: context?.security ? findingGrade(context.security) : null,
      missing: 'No scanner report, so the badge reads a dash.' },
    { name: 'legal', label: 'Legal', steps: findingSteps, grade: quality?.legal?.grade ?? null,
      missing: 'No lockfile or license check, so the badge reads a dash.' },
  ];
  return [{ name: 'repometry', label: 'Repometry', steps: [], grade: lowest(chapters.map(area => area.grade)),
    missing: 'No chapter was measured, so the badge reads a dash.' }, ...chapters];
}

/** The scale as one strip in the grade colours, the latest inspection's grade at full strength. */
function scale(steps: readonly Step[], current: Grade | null): HTMLElement {
  const box = element('div', 'profile-scale');
  const strip = element('div', 'profile-scale-strip');
  const words = element('div', 'profile-scale-words');
  for (const [grade, range] of steps) {
    const segment = element('span', 'profile-scale-grade', grade);
    segment.dataset.grade = grade;
    if (grade === current) segment.setAttribute('aria-current', 'true');
    strip.append(segment);
    words.append(element('span', '', range));
  }
  box.append(strip, words);
  return box;
}

/** Copies the snippet; without clipboard access the snippet is selected, ready for the copy shortcut. */
function copyButton(label: string, text: HTMLElement): HTMLButtonElement {
  const button = element('button', 'fx-copy profile-copy');
  button.type = 'button';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.append(copyIcon());
  copyOnClick(button, () => text.textContent ?? '', {
    copied: () => undefined,
    reset: () => undefined,
    refused: () => {
      const range = document.createRange();
      range.selectNodeContents(text);
      getSelection()?.removeAllRanges();
      getSelection()?.addRange(range);
    },
  });
  return button;
}

/** Both snippets at once, Markdown for a README and HTML for anything else. */
function snippets(area: Area): HTMLElement[] {
  const url = new URL(`./${area.name}.svg`, location.href).href;
  // A chapter's badge opens its own Overview tab; the repometry badge opens the report as it is.
  const home = new URL(area.name === 'repometry' ? './' : `./#overview?area=${area.name}`, location.href).href;
  const formats = [
    ['Markdown', `[![${area.label}](${url})](${home})`],
    ['HTML', `<a href="${home}"><img src="${url}" alt="${area.label}"></a>`],
  ] as const;
  return formats.map(([format, snippet]) => {
    const block = element('div', 'profile-snippet-block');
    const box = element('div', 'profile-snippet');
    const text = element('code', '', snippet);
    box.append(text, copyButton(`Copy the ${area.label.toLowerCase()} badge as ${format}`, text));
    block.append(element('h4', '', format), box);
    return block;
  });
}

/** The picked badge: what it grades by, why it reads a dash if it does, and its snippets. */
function details(area: Area, debt: string): HTMLElement[] {
  const parts: HTMLElement[] = [element('h3', '', area.label)];
  if (area.name === 'repometry') parts.push(element('p', 'fx-note', 'The lowest grade of the measured chapters.'));
  else parts.push(scale(area.steps, area.grade));
  // The ratio the maintainability scale grades, said under that scale alone.
  if (area.name === 'maintainability') parts.push(element('p', 'fx-note', debt));
  if (area.grade === null && area.name !== 'repometry') parts.push(element('p', 'fx-note', area.missing));
  return [...parts, ...snippets(area)];
}

/** How the maintainability grade's ratio is made: remediation time over the time the debt model gives the code. */
function debtNote(model: NonNullable<InspectionDetails['profile']>['debtModel'] | undefined): string {
  if (!model) return 'Debt ratio: remediation time over the estimated time to write the code.';
  const name = model.name === 'basic-cocomo-organic' ? 'basic COCOMO (organic)' : model.name;
  return `Debt ratio: remediation time over the time to write the code, by ${name}: ${model.scale} × KLOC^${model.exponent} person-months of ${count(Math.round(model.minutesPerPersonMonth / 60))} hours.`;
}

/** Every badge at once, as a README shows them; the badges pick the view below: the picked one's scale and the snippets that embed it. */
export function badges(latest: Latest, inspection: InspectionDetails | undefined): HTMLElement {
  const panel = element('aside', 'fx-aside profile-aside');
  panel.setAttribute('aria-label', 'Badges');
  const heading = element('div', 'fx-aside-heading');
  heading.append(element('h2', '', 'Badges'));
  const all = areas(latest);
  const debt = debtNote(inspection?.profile?.debtModel);
  const strip = element('div', 'profile-badge-tabs');
  strip.setAttribute('role', 'tablist');
  strip.setAttribute('aria-label', 'Badges');
  const body = element('section', 'fx-aside-section profile-badge-area');
  body.id = 'profile-badge-panel';
  body.setAttribute('role', 'tabpanel');
  const rows = all.map(area => {
    const tab = element('button', 'profile-badge-tab');
    tab.type = 'button';
    tab.id = `profile-badge-${area.name}`;
    tab.title = area.label;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', body.id);
    const image = element('img', 'profile-badge');
    image.src = `./${area.name}.svg`;
    image.alt = area.grade ? `${area.label}: ${area.grade}` : `${area.label}: not measured`;
    image.height = 20;
    tab.append(image);
    tab.addEventListener('click', () => pick(area.name));
    return tab;
  });
  strip.append(...rows);
  // Arrow keys move between the badges, as between any tabs; Home and End jump to the ends.
  strip.addEventListener('keydown', event => {
    const at = all.findIndex(area => area.name === picked);
    const next = event.key === 'ArrowRight' ? at + 1 : event.key === 'ArrowLeft' ? at - 1 : event.key === 'Home' ? 0
      : event.key === 'End' ? all.length - 1 : null;
    if (next === null) return;
    event.preventDefault();
    pick(all[(next + all.length) % all.length]!.name);
    rows[all.findIndex(area => area.name === picked)]!.focus();
  });

  function pick(name: Name): void {
    picked = name;
    for (const [index, row] of rows.entries()) {
      const selected = all[index]!.name === name;
      row.setAttribute('aria-selected', String(selected));
      row.tabIndex = selected ? 0 : -1;
    }
    body.setAttribute('aria-labelledby', `profile-badge-${name}`);
    body.replaceChildren(...details(all.find(area => area.name === name)!, debt));
  }

  pick(picked);
  panel.append(heading, strip, body);
  // The footnote closes the sidebar: what every badge shows.
  panel.append(element('p', 'fx-note profile-badge-note', 'Badges show the latest inspection; their links work once the report is hosted.'));
  return panel;
}
