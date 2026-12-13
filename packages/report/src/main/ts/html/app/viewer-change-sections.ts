// The sections of the change page's overview: the quality facts, the issues on the changed lines and the changed files.
import type { ChangedFile, ChangeFindingCount, ChangeFindingSummary, IssueEffect, PullReview, ReviewedIssue }
  from '../../json/wire/change-model.js';
import { withAdvisoryLinks } from './viewer-advisory-links.js';
import { count, element, fact, facts, link, quantity } from './viewer-dom.js';

const effects = { new: 'New', worsened: 'Worsened', improved: 'Improved', touched: 'Touched' } as const;
export type Side = 'base' | 'head';
type Digest = NonNullable<PullReview['digest']>;

export function changeHref(path: string, side: Side, line?: number): string {
  const args = new URLSearchParams({ path, side });
  if (line !== undefined) args.set('line', String(line));
  return `#changes?${args}`;
}

export function changeFacts(review: PullReview, { maintainability, security, legal, debt }: ChangeFindingSummary): HTMLElement {
  const { coverage, digest } = review;
  const licenseChanges = digest?.licenseChanges?.map(change => `${change.name} ${change.before} → ${change.after}`) ?? [];
  const section = element('section', 'change-section');
  section.append(element('h3', '', 'Quality'), facts(
    changedFact(review, 'Maintainability', 'maintainability', effectSummary(maintainability) || 'No new or worsened issues',
      debtValue(debt)),
    changedFact(review, 'Coverage', 'coverage', coverageValue(coverage),
      coverage.gate ? `${coverage.gate.minimumPercent}% minimum from ${count(coverage.gate.minimumLines)} measured lines` : undefined),
    changedFact(review, 'Security', 'security', effectSummary(security, true) || 'No new findings'),
    changedFact(review, 'Legal', 'legal', effectSummary(legal) || (licenseChanges.length ? quantity(licenseChanges.length, 'license change')
      : 'No license changes'), ...licenseChanges),
    changedFact(review, 'Dependencies', 'dependencies', dependencyValue(digest?.dependencies)),
  ));
  const notes = [...review.unmeasured, ...review.notes, ...coverage.unmapped];
  if (notes.length) {
    const details = element('ul', 'change-notes detail');
    for (const item of notes) {
      details.append(element('li', '', ('message' in item ? item.message : item.reason) + (item.path === undefined ? '' : ` · ${item.path}`)));
    }
    section.append(details);
  }
  return section;
}

function debtValue({ added, removed }: ChangeFindingSummary['debt']): string {
  return added || removed ? `${count(added)} min added · ${count(removed)} min removed` : 'Debt unchanged';
}

function coverageValue({ imported, percent, covered, total }: PullReview['coverage']): string {
  if (!imported) return 'Coverage not imported';
  return percent === null ? 'No measured lines changed' : `${percent.toFixed(2)}% · ${count(covered)} of ${quantity(total, 'line')}`;
}

function dependencyValue(dependencies: Digest['dependencies'] | undefined): string {
  return !dependencies || !Object.values(dependencies).some(total => total > 0) ? 'No changes'
    : `${count(dependencies.added)} added · ${count(dependencies.removed)} removed · ${count(dependencies.updated)} updated`;
}

function changedFact(review: PullReview, label: string, key: keyof Digest['categories'], value: string,
  ...context: (string | undefined)[]): HTMLElement {
  const state = review.digest?.categories[key];
  return state && state !== true && !(key === 'coverage' && review.coverage.gate?.status === 'failed') ? fact(label, 'Not measured', state.message)
    : state === undefined && review.digest !== undefined && key !== 'coverage' ? fact(label, 'Not inspected') : fact(label, value, ...context);
}

function effectSummary(issues: readonly ChangeFindingCount[], includeLevels = false): string {
  return issues.map(({ effect, total, levels }) => `${count(total)} ${effect}${includeLevels ? ` (${levels.join(', ')})` : ''}`).join(' · ');
}

export function issueSection(issues: readonly ReviewedIssue[], placement: (issue: ReviewedIssue) => string | undefined): HTMLElement {
  const section = element('section', 'change-section');
  section.append(element('h3', '', 'Issues'));
  if (!issues.length) section.append(element('p', 'detail', 'No issues on the changed lines.'));
  for (const effect of Object.keys(effects) as IssueEffect[]) {
    const selected = issues.filter(issue => issue.effect === effect);
    if (!selected.length) continue;
    const list = element('ul', 'change-list');
    list.append(...selected.map(issue => issueRow(issue, placement(issue))));
    const group = element('details', 'change-issue-group');
    group.open = effect === 'new' || effect === 'worsened';
    group.append(element('summary', '', `${effects[effect]} · ${count(selected.length)}`), list);
    section.append(group);
  }
  return section;
}

function issueRow({ finding, before, fixed }: ReviewedIssue, href: string | undefined): HTMLElement {
  const row = element('li', 'change-row change-issue');
  const title = element('span', 'change-message');
  title.append(...withAdvisoryLinks(finding.message));
  const location = finding.path ? `${finding.path}${finding.line ? `:${finding.line}` : ''}` : finding.rule;
  const details = element('span', 'detail change-path');
  details.append(href ? link(href, location) : location);
  row.append(title, details, element('span', 'change-severity detail', finding.level));
  if (before !== null) row.append(element('span', 'change-value detail', `${count(before)} → ${fixed ? 'Fixed' : count(finding.value)}`));
  return row;
}

export function fileSection(files: readonly ChangedFile[], issues: ReadonlyMap<ChangedFile, readonly ReviewedIssue[]>, coverageImported: boolean): HTMLElement {
  const section = element('section', 'change-section');
  section.append(element('h3', '', 'Changed files'));
  if (!files.length) section.append(element('p', 'detail', 'No files changed.'));
  const list = element('ul', 'change-list');
  list.append(...files.map(file => fileRow(file, issues.get(file)?.length ?? 0, coverageImported)));
  section.append(list);
  return section;
}

function fileRow(file: ChangedFile, issueCount: number, coverageImported: boolean): HTMLElement {
  const path = file.path ?? file.previous!;
  const row = element('li', 'change-row');
  const title = link(changeHref(path, file.path === null ? 'base' : 'head'), path, 'change-path');
  const status = fileStatus(file);
  const measurements = [quantity(issueCount, 'issue')];
  if (coverageImported) measurements.push(fileCoverage(file.coverage));
  if (status) measurements.unshift(status);
  row.append(title, element('span', 'detail change-path', measurements.join(' · ')));
  return row;
}

function fileStatus({ path, previous }: ChangedFile): string | undefined {
  if (path === null) return 'Deleted';
  if (previous === null) return 'Added';
  return previous === path ? undefined : `Renamed from ${previous}`;
}

function fileCoverage(coverage: ChangedFile['coverage']): string {
  return coverage?.covered == null || coverage.total === null
    ? 'Coverage unavailable' : `${count(coverage.covered)} of ${count(coverage.total)} changed lines covered`;
}
