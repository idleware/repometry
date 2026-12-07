import { validViewerChange } from '../../json/wire/change-model.js';
import type { ChangedFile, ChangeFindingCount, ChangeFindingSummary, IssueEffect, PullReview, ReviewedIssue, ViewerChange }
  from '../../json/wire/change-model.js';
import { decodeViewerSummary } from '../../json/wire/viewer-summary.js';
import type { ViewerSummary } from '../../json/wire/viewer-summary.js';
import { withAdvisoryLinks } from './viewer-advisory-links.js';
import { byId, count, element, fact, facts, link, notice, quantity } from './viewer-dom.js';
import { loadSource, useSources } from './viewer-source.js';
import { renderSource } from './viewer-source-view.js';

const verdicts = { passed: 'Passed', failed: 'Failed', unmeasured: 'Not measured' } as const;
const effects = { new: 'New', worsened: 'Worsened', improved: 'Improved', touched: 'Touched' } as const;
type Side = 'base' | 'head';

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

export function changeView({ review, reason, files, findings }: ViewerChange): HTMLElement {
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
    if (!file || !path) {
      if (fromSource) window.scrollTo({ top: overviewTop });
      return;
    }
    const line = Number(query.get('line')) || undefined;
    const title = element('h2', 'change-path', path);
    const body = element('div');
    source.replaceChildren(link('#changes', 'Changes', 'change-back'), title, body);
    window.scrollTo({ top: 0 });
    if (file.whole) { notice(body, 'Source lines are unavailable for this file.'); return; }
    notice(body, 'Loading source…');
    const text = await loadSource(side === 'base' ? review.mergeBase : review.head, path);
    if (requested !== hash) return;
    if (text === null) { notice(body, 'Source is unavailable in this checkout.'); return; }
    const notes = (fileIssues.get(file) ?? []).flatMap(({ finding, fixed }) => ((side === 'base') !== fixed || !finding.line) ? [] :
      [{ line: finding.line, level: finding.level, title: finding.rule, message: finding.message }]);
    renderSource(body, text, { path, line, notes, functions: [], changed: side === 'base' ? file.removed : file.added,
      choose: number => history.replaceState(history.state, '', changeHref(path, side, number)) });
  }
  window.addEventListener('hashchange', () => { void route(); });
  void route();
  return page;
}

function changeFacts(review: PullReview, { maintainability, security, legal, debt }: ChangeFindingSummary): HTMLElement {
  const { coverage, digest } = review;
  const { dependencies } = digest ?? {};
  const licenseChanges = digest?.licenseChanges?.map(change => `${change.name} ${change.before} → ${change.after}`) ?? [];
  const section = element('section', 'change-section');
  section.append(element('h3', '', 'Quality'), facts(
    changedFact(review, 'Maintainability', 'maintainability', effectSummary(maintainability) || 'No new or worsened issues',
      debt.added || debt.removed ? `${count(debt.added)} min added · ${count(debt.removed)} min removed` : 'Debt unchanged'),
    changedFact(review, 'Coverage', 'coverage', !coverage.imported ? 'Coverage not imported' : coverage.percent === null
      ? 'No measured lines changed' : `${coverage.percent.toFixed(2)}% · ${count(coverage.covered)} of ${count(coverage.total)} lines`,
      coverage.gate ? `${coverage.gate.minimumPercent}% minimum from ${count(coverage.gate.minimumLines)} measured lines` : undefined),
    changedFact(review, 'Security', 'security', effectSummary(security, true) || 'No new findings'),
    changedFact(review, 'Legal', 'legal', effectSummary(legal) || (licenseChanges.length ? quantity(licenseChanges.length, 'license change')
      : 'No license changes'), ...licenseChanges),
    changedFact(review, 'Dependencies', 'dependencies', !dependencies || !Object.values(dependencies).some(total => total > 0) ? 'No changes'
      : `${count(dependencies.added)} added · ${count(dependencies.removed)} removed · ${count(dependencies.updated)} updated`),
  ));
  if (review.notes.length || review.unmeasured.length || coverage.unmapped.length) {
    const details = element('ul', 'change-notes detail');
    for (const item of [...review.unmeasured, ...review.notes, ...coverage.unmapped]) {
      details.append(element('li', '', ('message' in item ? item.message : item.reason) + (item.path === undefined ? '' : ` · ${item.path}`)));
    }
    section.append(details);
  }
  return section;
}

function changedFact(review: PullReview, label: string, key: keyof NonNullable<PullReview['digest']>['categories'],
  value: string, ...context: (string | undefined)[]): HTMLElement {
  const state = review.digest?.categories[key];
  return state && state !== true && !(key === 'coverage' && review.coverage.gate?.status === 'failed') ? fact(label, 'Not measured', state.message)
    : state === undefined && review.digest !== undefined && key !== 'coverage' ? fact(label, 'Not inspected') : fact(label, value, ...context);
}

function effectSummary(issues: readonly ChangeFindingCount[], includeLevels = false): string {
  return issues.map(({ effect, total, levels }) => `${count(total)} ${effect}${includeLevels ? ` (${levels.join(', ')})` : ''}`).join(' · ');
}

function issueSection(issues: readonly ReviewedIssue[], placement: (issue: ReviewedIssue) => string | undefined): HTMLElement {
  const section = element('section', 'change-section');
  section.append(element('h3', '', 'Issues'));
  if (!issues.length) section.append(element('p', 'detail', 'No issues on the changed lines.'));
  for (const effect of Object.keys(effects) as IssueEffect[]) {
    const selected = issues.filter(issue => issue.effect === effect);
    if (!selected.length) continue;
    const list = element('ul', 'change-list');
    for (const issue of selected) {
      const { finding, before, fixed } = issue;
      const row = element('li', 'change-row change-issue');
      const title = element('span', 'change-message');
      title.append(...withAdvisoryLinks(finding.message));
      const href = placement(issue);
      const location = finding.path ? `${finding.path}${finding.line ? `:${finding.line}` : ''}` : finding.rule;
      const details = element('span', 'detail change-path');
      details.append(href ? link(href, location) : location);
      row.append(title, details, element('span', 'change-severity detail', finding.level));
      if (before !== null) row.append(element('span', 'change-value detail',
        `${count(before)} → ${fixed ? 'Fixed' : count(finding.value)}`));
      list.append(row);
    }
    const group = element('details', 'change-issue-group');
    group.open = effect === 'new' || effect === 'worsened';
    group.append(element('summary', '', `${effects[effect]} · ${count(selected.length)}`), list);
    section.append(group);
  }
  return section;
}

function fileSection(files: readonly ChangedFile[], issues: ReadonlyMap<ChangedFile, readonly ReviewedIssue[]>, coverageImported: boolean): HTMLElement {
  const section = element('section', 'change-section');
  section.append(element('h3', '', 'Changed files'));
  if (!files.length) section.append(element('p', 'detail', 'No files changed.'));
  const list = element('ul', 'change-list');
  for (const file of files) {
    const path = file.path ?? file.previous!;
    const row = element('li', 'change-row');
    const title = link(changeHref(path, file.path === null ? 'base' : 'head'), path, 'change-path');
    const status = file.path === null ? 'Deleted' : file.previous === null ? 'Added' : file.previous !== path ? `Renamed from ${file.previous}` : undefined;
    const coverage = file.coverage;
    const measurements = [quantity(issues.get(file)?.length ?? 0, 'issue')];
    if (coverageImported) measurements.push(coverage?.covered == null || coverage.total === null
      ? 'Coverage unavailable' : `${count(coverage.covered)} of ${count(coverage.total)} changed lines covered`);
    if (status) measurements.unshift(status);
    row.append(title, element('span', 'detail change-path', measurements.join(' · ')));
    list.append(row);
  }
  section.append(list);
  return section;
}

function changeHref(path: string, side: Side, line?: number): string {
  const args = new URLSearchParams({ path, side });
  if (line !== undefined) args.set('line', String(line));
  return `#changes?${args}`;
}
