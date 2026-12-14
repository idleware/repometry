import type { FindingLocation } from '@repometry/core/internal/model/finding.js';
import { annotationLimit } from '@repometry/core/internal/model/pull-review.js';
import type { IssueEffect, PullReview, ReviewedIssue } from '@repometry/core/internal/model/pull-review.js';
import { cell, clip, code, reviewFacts } from './pull-review-facts.js';

/** The first line of every review comment, which finds the comment to update. */
const reviewMarker = '<!-- repometry-review -->';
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
    ...reviewFacts(review).map(line => `- ${line}`), ''];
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
