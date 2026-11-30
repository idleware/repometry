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

export function reviewFindingCategory(kind: string): FindingCategory | undefined {
  if (kind === 'legal') return category.legal;
  if (kind === 'structure' || kind === 'duplication' || kind === 'lint') return category.maintainability;
  if (isSensitiveFinding(kind as Finding['category'])) return category.security;
  return undefined;
}

export function projectReviewDigest({ base, head, changes, coverage }: ReviewInputs, issues: readonly ReviewedIssue[]): ReviewDigest {
  const categories: Partial<Record<ReviewCategory, true | ReviewReason>> = {};
  const before = dependencyInventory(base.pluginData?.products);
  const after = dependencyInventory(head.pluginData?.products);
  const renamed = new Map(changes.files.flatMap(({ path, previous }) => path !== null && previous !== null ? [[path, previous] as const] : []));

  for (const report of [base, head]) {
    for (const finding of report.findings ?? []) {
      const category = reviewFindingCategory(finding.category);
      if (category !== undefined) categories[category] ??= true;
    }
    const pluginCategories = inspectionCategories(report, categories);
    const inventoryReaders = inventoryOperations(report);
    const paths = new Set(changes.files.map(file => report === base ? file.previous : file.path));
    for (const diagnostic of report.diagnostics) {
      const { operation, message, path } = diagnostic;
      if (path !== undefined && !paths.has(path) && !inventoryReaders.has(operation)) continue;
      const plugin = operation.slice(0, operation.lastIndexOf('/'));
      const affected = pluginCategories.get(plugin) ?? [];
      const reason = { operation, message, ...(path === undefined ? {} : { path }) };
      for (const category of affected) incomplete(categories, category, reason);
      if (categories.maintainability !== undefined && operation === recoveredSourceOperation) incomplete(categories, category.maintainability, reason);
      if (inventoryReaders.has(operation)) incomplete(categories, 'dependencies', reason);
    }
  }
  // Changed-line coverage is a host capability, including when the input was not supplied.
  categories.coverage ??= true;
  if (coverage?.report.gaps.length) incomplete(categories, 'coverage', { message: 'coverage has no record for some changed files' });

  const available = [...before ?? [], ...after ?? []];
  if (available.some(input => input.unverified)) incomplete(categories, 'legal', { message: 'dependency licence evidence is incomplete' });
  if (available.some(input => input.unverified && input.lockfile === undefined && input.packages.length === 0)) {
    incomplete(categories, 'dependencies', { message: 'a dependency inventory is unavailable for one or more lockfiles' });
  }
  if (before === undefined && after === undefined) delete categories.dependencies;
  else categories.dependencies ??= true;
  const dependencies = categories.dependencies === true ? compareDependencySources(before ?? [], after ?? [], renamed) : undefined;
  const licenseChanges = reviewedLicenseChanges(before ?? [], after ?? [], renamed, issues);
  return { categories, ...(dependencies === undefined ? {} : { dependencies }),
    ...(licenseChanges.length ? { licenseChanges } : {}) };
}

function inspectionCategories(report: Report, categories: Partial<Record<ReviewCategory, true | ReviewReason>>) {
  const result = new Map<string, Set<ReviewCategory>>();
  const add = (plugin: string, category: ReviewCategory) => {
    const known = result.get(plugin) ?? new Set<ReviewCategory>();
    known.add(category);
    result.set(plugin, known);
    categories[category] ??= true;
  };
  const plugins = report.appliedConfig.plugins;
  if (Array.isArray(plugins)) {
    for (const plugin of plugins) {
      if (!isRecord(plugin) || typeof plugin.id !== 'string' || !Array.isArray(plugin.kinds)) continue;
      for (const kind of plugin.kinds) {
        if (kind === 'coverage' || kind === 'security' || kind === 'legal') add(plugin.id, kind);
        if (kind === 'language' || kind === 'analysis') {
          const affected = result.get(plugin.id) ?? new Set<ReviewCategory>();
          affected.add(category.maintainability);
          result.set(plugin.id, affected);
        }
      }
    }
  }
  for (const { plugin, rules } of report.pluginData?.rules ?? []) {
    for (const rule of rules) {
      const category = reviewFindingCategory(rule.category);
      if (category !== undefined) add(plugin, category);
    }
  }
  return result;
}

function incomplete(categories: Partial<Record<ReviewCategory, true | ReviewReason>>, category: ReviewCategory, reason: ReviewReason) {
  const state = categories[category];
  if (state === undefined || state === true) categories[category] = reason;
}

function inventoryOperations({ appliedConfig }: Report): ReadonlySet<string> {
  const records = Array.isArray(appliedConfig.operations) ? appliedConfig.operations : [];
  return new Set(records.flatMap(record => {
    if (!isRecord(record) || typeof record.key !== 'string' || !isRecord(record.inputs)) return [];
    const inputs = Object.values(record.inputs);
    return inputs.length === 1 && isRecord(inputs[0]) && inputs[0].external === 'licenseFiles' ? [record.key] : [];
  }));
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
