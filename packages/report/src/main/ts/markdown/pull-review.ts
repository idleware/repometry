import type { FindingLocation } from '@repometry/core/internal/model/finding.js';
import { annotationLimit, reviewCategories } from '@repometry/core/internal/model/pull-review.js';
import type { IssueEffect, PullReview, ReviewedIssue, ReviewReason } from '@repometry/core/internal/model/pull-review.js';
import { reviewFindingCategory } from '@repometry/core/internal/usecases/review-digest.js';
import { debtEffect } from '@repometry/core/internal/usecases/review-effect.js';

/** The first line of every review comment, which finds the comment to update. */
export const reviewMarker = '<!-- repometry-review -->';
const maxLength = 60_000;
const assets = 'https://raw.githubusercontent.com/idleware/repometry/master/.github/assets';
const groups: readonly { readonly effect: IssueEffect; readonly title: string; readonly folded: boolean }[] = [
  { effect: 'new', title: 'New', folded: false }, { effect: 'worsened', title: 'Worsened', folded: false },
  { effect: 'improved', title: 'Improved', folded: true }, { effect: 'touched', title: 'Touched', folded: true },
];
const verdicts: Readonly<Record<PullReview['verdict'], string>> = { passed: 'Passed', failed: 'Failed', unmeasured: 'Not measured' };

/** The review as Markdown: the run summary and the pull request comment carry the same text. */
export function pullReviewMarkdown(review: PullReview, { github = false } = {}): string {
  const head = [reviewMarker, `## ${review.verdict === 'unmeasured' ? '' : `${flag(review.verdict, github)} `}repometry`, '', headline(review), '',
    ...facts(review).map(line => `- ${line}`), ''];
  const annotated = review.issues.filter(issue => issue.effect === 'new' || issue.effect === 'worsened').length;
  const ranges = review.coverage.uncovered.length;
  const tail = [...github && annotated > annotationLimit ? [`Annotated on the diff: ${annotationLimit} of ${annotated}.`, ''] : [],
    ...github && ranges > annotationLimit ? [`Annotated on the diff: ${annotationLimit} of ${ranges} uncovered ranges.`, ''] : []];
  const { lines, cut } = issueTables(review, maxLength - [...head, ...tail].join('\n').length - 200);
  return [...head, ...lines, ...tail, ...cut ? [`${cut} more issues not shown.`, ''] : []].join('\n');
}

/**
 * One table per group, then the uncovered changed lines, with as many rows as the budget allows. Rows keep their order
 * of importance: once one doesn't fit, every later row is counted as cut.
 */
function issueTables(review: PullReview, budget: number): { lines: string[]; cut: number } {
  const tables = [...groups.map(({ effect, title, folded }) => ({ title, folded, heads: ['File', 'Issue'],
    rows: review.issues.filter(issue => issue.effect === effect).map(issue => `| ${place(issue.finding)} | ${describe(issue)} |`) })),
  { title: 'Changed lines without coverage', folded: true, heads: ['Changed lines'],
    rows: review.coverage.uncovered.map(({ path, first, last }) => `| ${location({ path, line: first, endLine: last })} |`) }];
  const lines: string[] = [];
  let left = budget;
  let cut = 0;
  for (const table of tables) {
    const rendered = cut ? { lines: [], length: 0, cut: table.rows.length } : fitTable(table, left);
    lines.push(...rendered.lines);
    left -= rendered.length;
    cut += rendered.cut;
  }
  return { lines, cut };
}

function fitTable({ title, folded, heads, rows }: { title: string; folded: boolean; heads: string[]; rows: string[] }, budget: number) {
  const header = [...folded ? [`<details><summary>${title} (${rows.length})</summary>`, ''] : [`### ${title}`, ''],
    `| ${heads.join(' | ')} |`, `| ${heads.map(() => '---').join(' | ')} |`];
  const closing = folded ? ['', '</details>', ''] : [''];
  const kept: string[] = [];
  let length = [...header, ...closing].join('\n').length + 1;
  for (const row of rows) {
    if (length + row.length + 1 > budget) break;
    length += row.length + 1;
    kept.push(row);
  }
  const cut = rows.length - kept.length;
  return kept.length ? { lines: [...header, ...kept, ...closing], length, cut } : { lines: [], length: 0, cut };
}

/**
 * The verdict flag that, with the name, forms the logo. Comments load it from master, so these paths must never change.
 * It is cropped to its ink: at 17 px it stands on the heading's baseline at cap height.
 */
function flag(verdict: 'passed' | 'failed', github: boolean): string {
  const asset = (theme: string) => `${assets}/flag-${verdict}-${theme}.svg`;
  const image = `<img src="${asset('light')}" alt="" width="17" height="17">`;
  return github ? `<picture><source media="(prefers-color-scheme: dark)" srcset="${asset('dark')}">${image}</picture>` : image;
}

function headline({ verdict, issues, base, mergeBase, head, changedFiles }: PullReview): string {
  const counts = groups.map(({ effect }) => [effect, issues.filter(issue => issue.effect === effect).length] as const)
    .filter(([, count]) => count > 0).map(([effect, count]) => `${count} ${effect}`);
  const from = code(base);
  const what = changedFiles === 0 ? `no changes since ${from}`
    : `${counts.length ? counts.join(' · ') : 'no issues'} on the lines changed since ${from}`;
  return `**${verdicts[verdict]}** · ${what} (\`${mergeBase.slice(0, 7)}\` → \`${head.slice(0, 7)}\`)`;
}

function facts(review: PullReview): string[] {
  const { coverage, debt, unmeasured, notes } = review;
  const lines = review.digest === undefined ? [coverageLine(coverage)] : digestLines(review);
  if (review.digest === undefined && (debt.added || debt.removed)) lines.push(`Debt: +${debt.added} min added, −${debt.removed} min removed`);
  lines.push(...few(unmeasured).map(reason => `Not measured: ${typeof reason === 'string' ? reason : reasonText(reason)}`));
  const unmapped = coverage.unmapped.map(({ path }) => code(path));
  if (unmapped.length) {
    const named = unmapped.length > 3 ? `${unmapped.slice(0, 3).join(', ')} and ${unmapped.length - 3} more` : unmapped.join(', ');
    lines.push(`Coverage has no record for ${unmapped.length} changed ${unmapped.length === 1 ? 'file' : 'files'}: ${named}`);
  }
  lines.push(...few(notes).map(reason => `Note: ${typeof reason === 'string' ? reason : reasonText(reason)}`));
  return lines;
}

function digestLines({ digest, issues, coverage }: PullReview): string[] {
  const { categories, dependencies, licenseChanges } = digest!;
  const maintainability = issues.filter(({ finding }) => reviewFindingCategory(finding.category) === 'maintainability');
  const security = issues.filter(({ finding }) => reviewFindingCategory(finding.category) === 'security');
  const legal = issues.filter(({ finding }) => finding.category === 'legal');
  const licenseLines = licenseChanges?.slice(0, 3).map(({ name, before, after }) =>
    `${code(clip(name, 80))} ${cell(clip(before, 100))} → ${cell(clip(after, 100))}`) ?? [];
  if (licenseChanges && licenseChanges.length > licenseLines.length) licenseLines.push(`${licenseChanges.length - licenseLines.length} more`);

  const facts = {
    maintainability: maintainabilityLine(maintainability),
    coverage: coverageDigest(coverage),
    security: effectCounts(security, true) || 'ok · no new findings',
    legal: [effectCounts(legal), ...licenseLines].filter(Boolean).join(' · ') || 'ok · no licence changes',
    dependencies: dependencies === undefined || !Object.values(dependencies).some(count => count > 0) ? 'ok · no changes'
      : Object.entries(dependencies).filter(([, count]) => count > 0).map(([effect, count]) => `${count} ${effect}`).join(', '),
  };
  return reviewCategories.flatMap(category => {
    const state = categories[category];
    if (state === undefined) return [];
    const label = category[0]!.toUpperCase() + category.slice(1);
    const summary = state === true || (category === 'coverage' && coverage.gate?.status === 'failed') ? facts[category]
      : 'not measured: ' + clip(reasonText(state));
    return [`${label}: ${summary}`];
  });
}

function effectCounts(issues: readonly ReviewedIssue[], levels = false): string {
  return groups.filter(({ effect }) => effect !== 'touched').flatMap(({ effect }) => {
    const matches = issues.filter(issue => issue.effect === effect);
    if (!matches.length) return [];
    const present = levels ? [...new Set(matches.map(({ finding }) => finding.level))] : [];
    return [`${matches.length} ${effect}${present.length ? ` (${present.join(', ')})` : ''}`];
  }).join(' · ');
}

function maintainabilityLine(issues: readonly ReviewedIssue[]): string {
  const changes = effectCounts(issues);
  const { added, removed } = debtEffect(issues);
  return changes || added || removed
    ? [changes, added || removed ? `debt +${added} min, −${removed} min` : 'debt unchanged'].filter(Boolean).join(' · ')
    : 'ok · no new or worsened issues, debt unchanged';
}

function coverageDigest({ imported, covered, total, percent, gate }: PullReview['coverage']): string {
  if (!imported) return 'not imported';
  if (percent === null) return 'ok · no measured lines changed';
  const measured = `${percent.toFixed(2)}% of changed lines (${covered} of ${total})`;
  if (gate === null) return measured;
  return `${gate.status === 'failed' ? 'failed' : 'ok'} · ${measured}, minimum ${gate.minimumPercent}%`
    + (gate.status === 'not-applicable' ? ` applies from ${gate.minimumLines} measured lines` : '');
}

/** The first reasons, and a count of the rest. */
function few(reasons: readonly ReviewReason[], shown = 5): (ReviewReason | string)[] {
  return reasons.length > shown ? [...reasons.slice(0, shown), `${reasons.length - shown} more`] : [...reasons];
}

function coverageLine({ imported, covered, total, percent, gate }: PullReview['coverage']): string {
  if (!imported) return 'Coverage not imported';
  const measured = percent === null ? 'no measured lines' : `${percent.toFixed(2)}% (${covered} of ${total} lines)`;
  if (gate === null) return `Changed-line coverage: ${measured}`;
  const status = gate.status === 'not-applicable' ? `applies from ${gate.minimumLines} measured lines` : gate.status;
  return `Changed-line coverage: ${measured}, minimum ${gate.minimumPercent}%, ${status}`;
}

function reasonText({ operation, path, message }: ReviewReason): string {
  return [operation === undefined ? undefined : cell(operation), path === undefined ? undefined : `on ${code(path)}`].filter(Boolean).join(' ') + (operation || path ? ': ' : '')
    + cell(message);
}

function describe({ effect, finding, before, fixed, context }: ReviewedIssue): string {
  const parts = [clip(cell(finding.message))];
  if (fixed) parts.push('fixed');
  else if ((effect === 'worsened' || effect === 'improved') && before !== null) parts.push(`was ${before}`);
  if (context.length) parts.push(`same code as ${context.map(location).join(', ')}`);
  return parts.join(', ');
}

function place({ path, line, endLine }: { path?: string; line?: number; endLine?: number }): string {
  if (path === undefined) return '—';
  return line === undefined ? code(path) : location({ path, line, endLine: endLine ?? line });
}

function location({ path, line, endLine }: FindingLocation): string {
  return code(`${path}:${line}${endLine > line ? `–${endLine}` : ''}`);
}

function code(value: string): string {
  return `<code>${cell(value)}</code>`;
}

/** A long message is shortened, so one issue can't push the others out of the comment. */
function clip(value: string, length = 500): string {
  return value.length > length ? `${value.slice(0, length - 1)}…` : value;
}

function cell(value: string): string {
  return value.replaceAll('&', '&amp;').replace(/#(?=\d)/g, '&#35;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('|', '&#124;')
    .replace(/[\r\n]+/g, ' ').replaceAll('@', '@\u200b')
    .replace(/[\\[\]!\x60]/g, char => '&#' + char.charCodeAt(0) + ';')
    .replace(/\bhttps?:\/\//gi, scheme => scheme.replace(':', '&#58;'))
    .replace(/\bwww\./gi, host => host.replace('.', '&#46;'));
}
