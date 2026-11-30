import { loadShell, resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { Finding, QualitySummary } from '../../main/ts/report/json/wire/domain-types.js';
import type { InspectionContext } from '../../main/ts/report/json/wire/inspection-context-model.js';
import type { PublicHistoryEntry } from '../../main/ts/report/json/wire/public-history-model.js';
import { advisoriesOnly, renderDigestHead, renderInspection, renderQuality, renderRepository, renderScannerContext,
  repositoryHome } from '../../main/ts/report/html/app/viewer-overview-cards.js';

const sha = 'c'.repeat(40);

const report = (extra: Partial<PublicHistoryEntry> & Record<string, unknown> = {}): PublicHistoryEntry => ({
  sha, generatedAt: '2026-01-02T03:04:05Z', status: 'complete', files: 12, parsed: 12, lines: 900, functions: 40, maxComplexity: 7,
  lineCoverage: null, ...extra,
} as PublicHistoryEntry);

const quality = (extra: Partial<QualitySummary> = {}): QualitySummary => ({
  codeLines: null, comments: null, classes: null, cognitiveComplexity: null, duplication: null, maintainability: null, ...extra,
});

const legal = (extra: Partial<NonNullable<QualitySummary['legal']>> = {}): NonNullable<QualitySummary['legal']> =>
  ({ grade: 'A', checked: 10, inputs: 1, low: 0, medium: 0, high: 0, unknown: 0, ...extra });

const context = (security?: InspectionContext['security']): InspectionContext =>
  ({ exclusions: null, boundary: null, ...security ? { security } : {} });

const byId = (id: string) => document.getElementById(id)!;
const link = (id: string) => byId(id).querySelector('a')?.getAttribute('href') ?? null;

beforeEach(() => {
  resetDom();
  loadShell();
});

test('the Coverage card shows the covered share of the measured lines in a ring and leads to the uncovered files', () => {
  renderInspection(report({ lineCoverage: { covered: 850, total: 1000 } }));
  assert.equal(byId('coverage-detail').textContent, '85% of 1,000 lines');
  assert.equal(link('coverage-detail'), `#hotspots?sha=${sha}&rank=missedLines`);
  const mark = byId('coverage-mark');
  assert.equal(mark.dataset.grade, 'B');
  assert.equal(mark.querySelectorAll('circle').length, 2);
  assert.ok(mark.querySelector('circle.ring-arc'));
});

test('full coverage has nothing uncovered to lead to, and a measured zero shows the empty track alone', () => {
  renderInspection(report({ lineCoverage: { covered: 40, total: 40 } }));
  assert.equal(byId('coverage-detail').textContent, '100% of 40 lines');
  assert.equal(link('coverage-detail'), null);
  assert.equal(byId('coverage-mark').dataset.grade, 'A');
  renderInspection(report({ lineCoverage: { covered: 0, total: 40 } }));
  assert.equal(byId('coverage-mark').dataset.grade, 'F');
  assert.deepEqual([...byId('coverage-mark').querySelectorAll('circle')].map(circle => circle.getAttribute('class')), ['ring-track']);
});

test('without a coverage report the Coverage card says so and shows a dash', () => {
  renderInspection(report({ lineCoverage: { covered: 0, total: 0 } }));
  assert.equal(byId('coverage-detail').textContent, 'No coverage report');
  assert.equal(byId('coverage-mark').textContent, '–');
  assert.equal(byId('coverage-mark').dataset.grade, 'none');
});

test('the Dependencies card counts the packages and leads to them, or says why it has none', () => {
  renderInspection(report());
  assert.equal(byId('dependencies-detail').textContent, 'No dependency data');
  renderInspection(report({ dependencies: { total: 0, inputs: 0, withFindings: 0 } }));
  assert.equal(byId('dependencies-detail').textContent, 'No lockfile');
  assert.equal(link('dependencies-detail'), null);
  renderInspection(report({ dependencies: { total: 1, inputs: 1, withFindings: 0 } }));
  assert.equal(byId('dependencies-detail').textContent, '1 package');
  renderInspection(report({ dependencies: { total: 1204, inputs: 2, withFindings: 3 } }));
  assert.equal(byId('dependencies-detail').textContent, '1,204 packages');
  assert.equal(link('dependencies-detail'), `#dependencies?sha=${sha}`);
});

test('the Maintainability card shows the grade and counts the code smells, linked only when there are some', () => {
  renderQuality(report(), quality({ maintainability: { smells: 3, effortMinutes: 45, debtRatio: 0.02, grade: 'B' } }));
  assert.equal(byId('maintainability').textContent, 'B');
  assert.equal(byId('maintainability').dataset.grade, 'B');
  assert.equal(byId('maintainability-detail').textContent, '3 code smells');
  assert.equal(link('maintainability-detail'), `#issues?sha=${sha}&category=structure,duplication`);
  renderQuality(report(), quality({ maintainability: { smells: 0, effortMinutes: 0, debtRatio: 0, grade: 'A' } }));
  assert.equal(byId('maintainability-detail').textContent, '0 code smells');
  assert.equal(link('maintainability-detail'), null);
});

test('an inspection without a maintainability measure reads as not measured', () => {
  renderQuality(report(), undefined);
  assert.equal(byId('maintainability').textContent, '–');
  assert.equal(byId('maintainability').dataset.grade, 'none');
  assert.equal(byId('maintainability-detail').textContent, 'Not measured');
  assert.equal(byId('legal-mark').textContent, '–');
  assert.equal(byId('legal-mark').dataset.grade, 'none');
  assert.equal(byId('legal-detail').textContent, 'No license data');
});

test('the Legal card names unknown and denied licenses first, then the other findings, and leads to them', () => {
  renderQuality(report(), quality({ legal: legal({ grade: 'D', high: 1, medium: 2, low: 3, unknownLicenses: 2, deniedLicenses: 1 }) }));
  assert.equal(byId('legal-mark').textContent, 'D');
  assert.equal(byId('legal-mark').dataset.grade, 'D');
  assert.equal(byId('legal-detail').textContent, '2 without a known license, 1 denied, 3 other findings');
  assert.equal(link('legal-detail'), `#issues?sha=${sha}&category=legal`);
  renderQuality(report(), quality({ legal: legal({ grade: 'B', low: 1, deniedLicenses: 1 }) }));
  assert.equal(byId('legal-detail').textContent, '1 denied');
});

test('the Legal card counts plain findings, or says there are none without a link', () => {
  renderQuality(report(), quality({ legal: legal({ grade: 'C', medium: 1, low: 1 }) }));
  assert.equal(byId('legal-detail').textContent, '2 findings');
  assert.equal(link('legal-detail'), `#issues?sha=${sha}&category=legal`);
  renderQuality(report(), quality({ legal: legal() }));
  assert.equal(byId('legal-detail').textContent, 'No findings');
  assert.equal(link('legal-detail'), null);
});

test('the Digest card counts the commits, else the code lines, else the files', () => {
  renderQuality(report({ commitCount: 1234 }), quality({ codeLines: 5000 }));
  assert.equal(byId('digest-detail').textContent, '1,234 commits');
  renderQuality(report(), quality({ codeLines: 1 }));
  assert.equal(byId('digest-detail').textContent, '1 code line');
  renderQuality(report({ files: 12 }), quality());
  assert.equal(byId('digest-detail').textContent, '12 files');
});

test('the Security card grades by the worst finding and lists the counts by severity, linked to the findings', () => {
  renderScannerContext(context({ critical: 1, high: 2, medium: 0, low: 3, unknown: 1 }), sha);
  const mark = byId('security-mark');
  assert.equal(mark.textContent, 'F');
  assert.equal(mark.title, 'Security F: critical risk');
  assert.equal(mark.dataset.severity, 'critical');
  assert.equal(byId('security-detail').textContent, '1 critical · 2 high · 3 low · 1 unclassified');
  assert.equal(link('security-detail'), `#issues?sha=${sha}&category=security,dependency,secret,infrastructure`);
  renderScannerContext(context({ high: 1, medium: 4, low: 0, unknown: 0 }), sha);
  assert.equal(mark.textContent, 'D');
  assert.equal(mark.dataset.severity, 'high');
  renderScannerContext(context({ high: 0, medium: 4, low: 0, unknown: 0 }), sha);
  assert.equal(mark.textContent, 'C');
  renderScannerContext(context({ high: 0, medium: 0, low: 0, unknown: 2 }), sha);
  assert.equal(mark.textContent, 'B');
  assert.equal(mark.dataset.severity, 'low');
  assert.equal(byId('security-detail').textContent, '2 unclassified');
});

test('a clean scan grades A with no link, and no scanner report shows a dash', () => {
  renderScannerContext(context({ high: 0, medium: 0, low: 0, unknown: 0 }), sha);
  assert.equal(byId('security-mark').textContent, 'A');
  assert.equal(byId('security-mark').dataset.severity, 'clear');
  assert.equal(byId('security-detail').textContent, 'No findings');
  assert.equal(link('security-detail'), null);
  renderScannerContext(undefined, sha);
  assert.equal(byId('security-mark').textContent, '–');
  assert.equal(byId('security-mark').title, '');
  assert.equal(byId('security-mark').dataset.severity, 'none');
  assert.equal(byId('security-detail').textContent, 'No scanner report');
});

const advisory = (name: string): Finding => ({ tool: 'advisories', rule: 'vulnerable-dependency', category: 'dependency', level: 'high',
  message: `${name} has a known advisory`, path: 'package-lock.json', anchor: name });

test('the Security card leads to the Advisories view where every security finding is a known advisory', () => {
  const counts = { total: 10, inputs: 1, withFindings: 0, vulnerable: 2, advisoryStatus: 'checked' as const };
  renderScannerContext(context({ high: 2, medium: 0, low: 0, unknown: 0 }), sha, { counts, findings: [advisory('lodash'), advisory('minimist')] });
  assert.equal(link('security-detail'), `#dependencies?sha=${sha}&view=advisories`);
  // A secret beside the advisories sends the card back to Issues.
  const secret: Finding = { tool: 'gitleaks', rule: 'aws-key', category: 'secret', level: 'high', message: 'A key', path: 'a.env' };
  renderScannerContext(context({ high: 3, medium: 0, low: 0, unknown: 0 }), sha, { counts, findings: [advisory('lodash'), secret] });
  assert.equal(link('security-detail'), `#issues?sha=${sha}&category=security,dependency,secret,infrastructure`);
});

test('the Advisories view is chosen only when the advisories were checked, found some, and the findings are known', () => {
  const findings = [advisory('lodash')];
  const counts = { total: 10, inputs: 1, withFindings: 0, vulnerable: 1, advisoryStatus: 'checked' as const };
  assert.equal(advisoriesOnly(counts, findings), true);
  assert.equal(advisoriesOnly({ ...counts, advisoryStatus: 'not-checked' }, findings), false);
  assert.equal(advisoriesOnly({ ...counts, vulnerable: 0 }, findings), false);
  assert.equal(advisoriesOnly(counts, undefined), false);
  assert.equal(advisoriesOnly(undefined, findings), false);
  // Legal findings are no security findings: with none left, there is nothing for the view to show.
  assert.equal(advisoriesOnly(counts, [{ ...advisory('x'), category: 'legal' }]), false);
});

test('the repository home is read from the forge file-page template, and anything that is no web page is dropped', () => {
  assert.equal(repositoryHome('https://github.com/acme/tool/blob/{sha}/{path}#L{line}'), 'https://github.com/acme/tool');
  assert.equal(repositoryHome('https://gitlab.com/group/sub/tool/-/blob/{sha}/{path}'), 'https://gitlab.com/group/sub/tool');
  assert.equal(repositoryHome('https://codeberg.org/acme/tool/src/commit/{sha}/{path}'), 'https://codeberg.org/acme/tool');
  assert.equal(repositoryHome('https://example.com/acme/tool/'), 'https://example.com/acme/tool');
  assert.equal(repositoryHome('https://example.com/{path}'), undefined);
  assert.equal(repositoryHome('file:///repo/{path}'), undefined);
  assert.equal(repositoryHome(undefined), undefined);
  assert.equal(repositoryHome(''), undefined);
});

test('the Digest card links a GitHub repository with its mark, labelled with the host and path', () => {
  renderRepository({ provider: 'github', web: 'https://github.com/acme/tool/blob/{sha}/{path}' });
  const anchor = byId('digest-link') as HTMLAnchorElement;
  assert.equal(anchor.hidden, false);
  assert.equal(anchor.getAttribute('href'), 'https://github.com/acme/tool');
  assert.equal(anchor.rel, 'noopener');
  assert.equal(anchor.title, 'github.com/acme/tool');
  assert.equal(anchor.getAttribute('aria-label'), 'Open github.com/acme/tool');
  const mark = byId('digest-mark').querySelector('svg')!;
  assert.ok(mark.classList.contains('mark-forge'));
  assert.equal(mark.getAttribute('focusable'), 'false');
});

test('another forge gets the link but keeps the plain mark, and a view without a forge page has no link', () => {
  const before = byId('digest-mark').innerHTML;
  renderRepository({ provider: 'gitlab', web: 'https://gitlab.com/acme/tool/-/blob/{sha}/{path}' });
  assert.equal(byId('digest-link').hidden, false);
  assert.equal(byId('digest-link').getAttribute('href'), 'https://gitlab.com/acme/tool');
  assert.equal(byId('digest-mark').innerHTML, before);
  renderRepository({ provider: 'local' });
  assert.equal(byId('digest-link').hidden, true);
  renderRepository(undefined);
  assert.equal(byId('digest-link').hidden, true);
});

test('the Digest head shows the description and the keywords on the Digest tab only, skipping blank keywords', () => {
  renderDigestHead(true, { description: 'Code metrics without a server', keywords: ['metrics', ' ', 'coverage'] });
  assert.equal(byId('digest-head').hidden, false);
  assert.equal(byId('digest-about').textContent, 'Code metrics without a server');
  assert.equal(byId('digest-about').hidden, false);
  assert.deepEqual([...byId('digest-keywords').querySelectorAll('li')].map(item => item.textContent), ['metrics', 'coverage']);
  assert.equal(byId('digest-keywords').hidden, false);
  renderDigestHead(false, { description: 'Code metrics without a server' });
  assert.equal(byId('digest-head').hidden, true);
});

test('the Digest head hides what the manifest leaves out, and itself when nothing is left', () => {
  renderDigestHead(true, { keywords: ['metrics'] });
  assert.equal(byId('digest-head').hidden, false);
  assert.equal(byId('digest-about').hidden, true);
  assert.equal(byId('digest-about').textContent, '');
  renderDigestHead(true, { description: 'Only words' });
  assert.equal(byId('digest-keywords').hidden, true);
  assert.equal(byId('digest-keywords').children.length, 0);
  renderDigestHead(true, { keywords: ['  '] });
  assert.equal(byId('digest-head').hidden, true);
  renderDigestHead(true, undefined);
  assert.equal(byId('digest-head').hidden, true);
});
