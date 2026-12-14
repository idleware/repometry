import { reviewCategories } from '@repometry/core/internal/model/pull-review.js';
import type { IssueEffect, PullReview, ReviewedIssue, ReviewReason } from '@repometry/core/internal/model/pull-review.js';
import { reviewFindingCategory } from '@repometry/core/internal/usecases/review-digest.js';
import { debtEffect } from '@repometry/core/internal/usecases/review-effect.js';

const reportedEffects: readonly IssueEffect[] = ['new', 'worsened', 'improved'];

export function reviewFacts(review: PullReview): string[] {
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
    legal: [effectCounts(legal), ...licenseLines].filter(Boolean).join(' · ') || 'ok · no license changes',
    dependencies: dependencies === undefined || !Object.values(dependencies).some(count => count > 0) ? 'ok · no changes'
      : Object.entries(dependencies).filter(([, count]) => count > 0).map(([effect, count]) => `${count} ${effect}`).join(', '),
  };
  return reviewCategories.flatMap(category => {
    const state = categories[category];
    if (state === undefined) return [];
    const label = category[0]!.toUpperCase() + category.slice(1);
    const failedCoverage = category === 'coverage' && coverage.gate?.status === 'failed';
    const summary = state === true || failedCoverage ? facts[category]
      : 'not measured: ' + clip(reasonText(state));
    return [`${label}: ${summary}`];
  });
}

function effectCounts(issues: readonly ReviewedIssue[], levels = false): string {
  return reportedEffects.flatMap(effect => {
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

export function code(value: string): string {
  return `<code>${cell(value)}</code>`;
}

/** A long message is shortened, so one issue can't push the others out of the comment. */
export function clip(value: string, length = 500): string {
  return value.length > length ? `${value.slice(0, length - 1)}…` : value;
}

export function cell(value: string): string {
  return value.replaceAll('&', '&amp;').replace(/#(?=\d)/g, '&#35;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('|', '&#124;')
    .replace(/[\r\n]+/g, ' ').replaceAll('@', '@\u200b')
    .replace(/[\\[\]!\x60]/g, char => '&#' + char.charCodeAt(0) + ';')
    .replace(/\bhttps?:\/\//gi, scheme => scheme.replace(':', '&#58;'))
    .replace(/\bwww\./gi, host => host.replace('.', '&#46;'));
}
