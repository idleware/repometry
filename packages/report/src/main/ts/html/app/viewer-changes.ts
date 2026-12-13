import { validViewerChange } from '../../json/wire/change-model.js';
import type { ChangedFile, ReviewedIssue, ViewerChange } from '../../json/wire/change-model.js';
import { decodeViewerSummary } from '../../json/wire/viewer-summary.js';
import type { ViewerSummary } from '../../json/wire/viewer-summary.js';
import { changeFacts, changeHref, fileSection, issueSection } from './viewer-change-sections.js';
import type { Side } from './viewer-change-sections.js';
import { byId, element, link, notice, quantity } from './viewer-dom.js';
import { useLanguages } from './viewer-languages.js';
import { loadSource, useSources } from './viewer-source.js';
import { renderSource } from './viewer-source-view.js';

const verdicts = { passed: 'Passed', failed: 'Failed', unmeasured: 'Not measured' } as const;

export async function showChange(): Promise<void> {
  const main = byId('main');
  const message = byId('message');
  byId('navigation').hidden = true;
  document.querySelector<HTMLAnchorElement>('.brand')?.setAttribute('href', '#changes');
  message.textContent = 'Loading change…';
  history.scrollRestoration = 'manual';
  try {
    const response = await fetch('./summary.json');
    const bundle = response.ok ? decodeViewerSummary(await response.json()) as ViewerSummary : undefined;
    if (!bundle || !validViewerChange(bundle.change)) throw new Error('Invalid change report');
    useSources(bundle.sources);
    main.replaceChildren(changeView(bundle.change));
  } catch {
    notice(main, 'Could not load the change report.');
  }
}

export function changeView({ review, reason, files, findings, languages }: ViewerChange): HTMLElement {
  const page = element('div', 'change-page');
  const overview = element('div');
  const source = element('section', 'change-source');
  const headFiles = new Map(files.flatMap(file => file.path === null ? [] : [[file.path, file] as const]));
  const baseFiles = new Map(files.flatMap(file => file.previous === null ? [] : [[file.previous, file] as const]));
  const bySide = { head: headFiles, base: baseFiles };
  const header = element('header', 'change-header');
  const status = element('span', 'change-verdict', verdicts[review.verdict]);
  status.dataset.verdict = review.verdict;
  const heading = element('h2', '', 'Changes');
  heading.append(status);
  const revisions = element('p', 'change-revisions');
  const base = element('code', '', review.base);
  base.title = review.mergeBase;
  const head = element('code', '', review.head.slice(0, 7));
  head.title = review.head;
  revisions.append(base, ' → ', head, element('span', '', quantity(review.changedFiles, 'changed file')));
  header.append(heading, revisions, element('p', 'change-reason', review.verdict === 'passed'
    ? 'The change meets the review thresholds.' : reason.replace(/^Review (?:failed|not measured): /, '')));
  const placement = (issue: ReviewedIssue) => {
    const side = issue.fixed ? 'base' : 'head';
    const { path, line } = issue.finding;
    return path && bySide[side].has(path) ? changeHref(path, side, line) : undefined;
  };
  const fileIssues = new Map<ChangedFile, ReviewedIssue[]>();
  for (const issue of review.issues) {
    const side = issue.fixed ? 'base' : 'head';
    const file = issue.finding.path && bySide[side].get(issue.finding.path);
    if (file) fileIssues.set(file, [...fileIssues.get(file) ?? [], issue]);
  }
  overview.append(header, changeFacts(review, findings), issueSection(review.issues, placement), fileSection(files, fileIssues, review.coverage.imported));
  page.append(overview, source);
  let requested: string | undefined;
  let overviewTop = 0;
  async function route(): Promise<void> {
    const hash = location.hash;
    if (hash === requested) return;
    const query = new URLSearchParams(hash.startsWith('#changes?') ? hash.slice(9) : '');
    const path = query.get('path');
    const side = query.get('side') === 'base' ? 'base' : 'head';
    const file = path && bySide[side].get(path);
    requested = hash;
    const fromSource = overview.hidden;
    if (file && !fromSource) overviewTop = window.scrollY;
    overview.hidden = Boolean(file);
    source.hidden = !file;
    if (file && path) await openFile(file, path, side, Number(query.get('line')) || undefined);
    else if (fromSource) window.scrollTo({ top: overviewTop });
  }
  /** Shows a file's source on one side of the change, unless the reader has moved on while it loads. */
  async function openFile(file: ChangedFile, path: string, side: Side, line: number | undefined): Promise<void> {
    const shown = requested;
    const title = element('h2', 'change-path', path);
    const body = element('div');
    source.replaceChildren(link('#changes', 'Changes', 'change-back'), title, body);
    window.scrollTo({ top: 0 });
    if (file.whole) { notice(body, 'Source lines are unavailable for this file.'); return; }
    notice(body, 'Loading source…');
    const text = await loadSource(side === 'base' ? review.mergeBase : review.head, path);
    if (requested !== shown) return;
    if (text === null) { notice(body, 'Source is unavailable in this checkout.'); return; }
    // Only the shown file is registered: a path on both sides of the change takes the language of the side on screen.
    useLanguages({ languages, files: [{ path, language: side === 'base' ? file.previousLanguage : file.language }] });
    const notes = (fileIssues.get(file) ?? []).flatMap(({ finding, fixed }) => ((side === 'base') !== fixed || !finding.line) ? [] :
      [{ line: finding.line, level: finding.level, title: finding.rule, message: finding.message }]);
    renderSource(body, text, { path, line, notes, functions: [], changed: side === 'base' ? file.removed : file.added,
      choose: number => history.replaceState(history.state, '', changeHref(path, side, number)) });
  }
  window.addEventListener('hashchange', () => { void route(); });
  void route();
  return page;
}
