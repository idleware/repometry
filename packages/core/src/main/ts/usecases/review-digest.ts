import { dependencyInventory } from '../model/dependency-inventory.js';
import { isSensitiveFinding } from '../model/finding.js';
import type { Finding } from '../model/finding.js';
import { category } from '../model/inspection-category.js';
import { isRecord } from '../model/plugin-data.js';
import type { ReviewCategory, ReviewDigest, ReviewedIssue, ReviewReason } from '../model/pull-review.js';
import { recoveredSourceOperation } from '../model/report.js';
import type { Report } from '../model/report.js';
import { changedDependencyLicenses, compareDependencySources } from './review-dependencies.js';
import type { ReviewInputs } from './review.js';

type FindingCategory = typeof category.maintainability | typeof category.security | typeof category.legal;
type Categories = Partial<Record<ReviewCategory, true | ReviewReason>>;
type Inventory = NonNullable<ReturnType<typeof dependencyInventory>>;
/** A plugin's category, and whether running the plugin makes that category available. */
type Claim = readonly [plugin: string, category: ReviewCategory, available: boolean];

const findingCategories: Readonly<Record<string, FindingCategory>> = {
  legal: category.legal, structure: category.maintainability, duplication: category.maintainability, lint: category.maintainability,
};

const kindCategories = new Map<unknown, readonly [ReviewCategory, boolean]>([
  ['coverage', [category.coverage, true]], ['security', [category.security, true]], ['legal', [category.legal, true]],
  ['language', [category.maintainability, false]], ['analysis', [category.maintainability, false]],
]);

export function reviewFindingCategory(kind: string): FindingCategory | undefined {
  if (Object.hasOwn(findingCategories, kind)) return findingCategories[kind];
  return isSensitiveFinding(kind as Finding['category']) ? category.security : undefined;
}

export function projectReviewDigest({ base, head, changes, coverage }: ReviewInputs, issues: readonly ReviewedIssue[]): ReviewDigest {
  const categories: Categories = {};
  const before = dependencyInventory(base.pluginData?.products);
  const after = dependencyInventory(head.pluginData?.products);
  const renamed = new Map(changes.files.flatMap(({ path, previous }) => path !== null && previous !== null ? [[path, previous] as const] : []));
  for (const report of [base, head]) {
    reviewReport(categories, report, new Set(changes.files.map(file => report === base ? file.previous : file.path)));
  }
  // Changed-line coverage is a host capability, including when the input was not supplied.
  categories.coverage ??= true;
  // Changed files without a coverage record stay listed; coverage is measured once a changed line is.
  if (coverage?.report.gaps.length && coverage.report.total === 0) {
    incomplete(categories, 'coverage', { message: 'coverage has no record for some changed files' });
  }
  const [previous = [], current = []] = [before, after];
  const changed = new Set(changes.files.flatMap(({ path, previous }) => [path, previous]));
  reviewInventories(categories, touchedInventories(previous, current, renamed, changed), [before, after].some(inventory => inventory !== undefined));
  const licenseChanges = reviewedLicenseChanges(previous, current, renamed, issues);
  return { categories,
    ...(categories.dependencies === true ? { dependencies: compareDependencySources(previous, current, renamed) } : {}),
    ...(licenseChanges.length ? { licenseChanges } : {}) };
}

function reviewReport(categories: Categories, report: Report, paths: ReadonlySet<string | null>): void {
  markAvailable(categories, (report.findings ?? []).flatMap(finding => reviewFindingCategory(finding.category) ?? []));
  const plugins = inspectionCategories(report, categories);
  const readers = inventoryOperations(report);
  const relevant = report.diagnostics.filter(({ operation, path }) => path === undefined || paths.has(path) || readers.has(operation));
  for (const { operation, message, path } of relevant) {
    const reason = diagnosticReason(operation, message, path);
    for (const name of affectedCategories(categories, plugins, readers, operation)) incomplete(categories, name, reason);
  }
}

function diagnosticReason(operation: string, message: string, path: string | undefined): ReviewReason {
  return { operation, message, ...(path === undefined ? {} : { path }) };
}

/** Categories a diagnostic of this operation leaves incomplete. */
function affectedCategories(categories: Categories, plugins: ReadonlyMap<string, ReadonlySet<ReviewCategory>>,
  readers: ReadonlySet<string>, operation: string): ReviewCategory[] {
  const recovered = categories.maintainability !== undefined && operation === recoveredSourceOperation;
  return [...plugins.get(operation.slice(0, operation.lastIndexOf('/'))) ?? [],
    ...(recovered ? [category.maintainability] : []), ...(readers.has(operation) ? ['dependencies' as const] : [])];
}

function inspectionCategories(report: Report, categories: Categories): ReadonlyMap<string, ReadonlySet<ReviewCategory>> {
  const claims = [...configuredClaims(report), ...ruleClaims(report)];
  markAvailable(categories, claims.filter(([, , available]) => available).map(([, affected]) => affected));
  const result = new Map<string, Set<ReviewCategory>>();
  for (const [plugin, affected] of claims) result.set(plugin, (result.get(plugin) ?? new Set<ReviewCategory>()).add(affected));
  return result;
}

function configuredClaims({ appliedConfig }: Report): Claim[] {
  return list(appliedConfig.plugins).filter(isConfiguredPlugin).flatMap(({ id, kinds }) => kinds.flatMap(kind => {
    const claim = kindCategories.get(kind);
    return claim === undefined ? [] : [[id, ...claim] as const];
  }));
}

function isConfiguredPlugin(value: unknown): value is { readonly id: string; readonly kinds: readonly unknown[] } {
  return isRecord(value) && typeof value.id === 'string' && Array.isArray(value.kinds);
}

function ruleClaims(report: Report): Claim[] {
  return (report.pluginData?.rules ?? []).flatMap(({ plugin, rules }) =>
    rules.flatMap(rule => reviewFindingCategory(rule.category) ?? []).map(found => [plugin, found, true] as const));
}

function markAvailable(categories: Categories, available: readonly ReviewCategory[]): void {
  for (const name of available) categories[name] ??= true;
}

function incomplete(categories: Categories, category: ReviewCategory, reason: ReviewReason) {
  // An absent or complete category records the first reason it is incomplete.
  if (typeof categories[category] !== 'object') categories[category] = reason;
}

/** The dependency inputs a change can affect: those whose lockfile it changes or whose dependencies differ between base and head. */
function touchedInventories(before: Inventory, after: Inventory, renamed: ReadonlyMap<string, string>, changed: ReadonlySet<string | null>): Inventory {
  const previous = new Map(before.map(input => [input.path, input]));
  const touched = after.flatMap(head => {
    const path = renamed.get(head.path) ?? head.path;
    const base = previous.get(path);
    previous.delete(path);
    if (base === undefined) return [head];
    const differ = changed.has(head.path) || Object.values(compareDependencySources([base], [head], renamed)).some(count => count > 0);
    return differ ? [head, base] : [];
  });
  return [...touched, ...previous.values()];
}

function reviewInventories(categories: Categories, inputs: Inventory, inventoried: boolean): void {
  if (inputs.some(input => input.unverified)) incomplete(categories, 'legal', { message: 'dependency license evidence is incomplete' });
  if (inputs.some(input => input.unverified && input.lockfile === undefined && input.packages.length === 0)) {
    incomplete(categories, 'dependencies', { message: 'a dependency inventory is unavailable for one or more lockfiles' });
  }
  if (inventoried) categories.dependencies ??= true;
  else delete categories.dependencies;
}


function inventoryOperations({ appliedConfig }: Report): ReadonlySet<string> {
  return new Set(list(appliedConfig.operations).filter(readsLicenseFiles).map(({ key }) => key));
}

function readsLicenseFiles(record: unknown): record is { readonly key: string } {
  if (!isRecord(record) || typeof record.key !== 'string' || !isRecord(record.inputs)) return false;
  const inputs = Object.values(record.inputs);
  return inputs.length === 1 && isRecord(inputs[0]) && inputs[0].external === 'licenseFiles';
}

function list(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function reviewedLicenseChanges(before: NonNullable<ReturnType<typeof dependencyInventory>>, after: typeof before,
  renamed: ReadonlyMap<string, string>, issues: readonly ReviewedIssue[]): NonNullable<ReviewDigest['licenseChanges']> {
  const key = (path: string | undefined, name: string | undefined, line: number | undefined) => JSON.stringify([path, name, line]);
  const reviewed = new Set(issues.filter(({ finding }) => finding.category === category.legal && finding.rule === 'license-changed')
    .map(({ finding: { path, anchor, line } }) => key(path, anchor, line)));
  if (reviewed.size === 0) return [];
  const previous = new Map(before.map(input => [input.path, input]));
  return after.flatMap(head => {
    const base = previous.get(renamed.get(head.path) ?? head.path);
    return base === undefined ? [] : changedDependencyLicenses(base, head).flatMap(({ dependency: { name, line }, before, after }) =>
      reviewed.has(key(head.path, name, line)) ? [{ name, before, after }] : []);
  });
}
