import { isRecord } from './plugin.js';
import type { MetricDescriptor, Plugin, ProductDeclaration, RuleDescriptor } from './plugin.js';
import { findingResult } from '../model/finding.js';
import { definitions, measurements } from '../model/measurement.js';
import { structureMeasures } from '../model/code-structure.js';
import { isLanguageDisplay, isLanguageSyntax } from '../model/language.js';

type Check = (value: unknown) => boolean;
type Fields = readonly (readonly [key: string, check: Check])[];

const kinds = new Set(['language', 'analysis', 'coverage', 'security', 'legal', 'import', 'source']);
const persistence = new Set(['report', 'cache', 'transient']);
const units = new Set(['count', 'ratio', 'minutes']);
const scopes = new Set(['repository', 'file', 'function']);
const aggregates = new Set(['sum', 'max', 'none']);
const directions = new Set(['lower', 'higher', 'none']);
const coreMetrics = new Set<string>(Object.values(definitions));
const rowContracts = new Set<unknown>([measurements.id, findingResult.id]);
const ruleDefaults = new Set(['limit', 'cost']);

/** Checked in order: the first failure names the problem. */
const manifestChecks: readonly (readonly [valid: (plugin: Plugin) => boolean, message: (id: string) => string])[] = [
  [plugin => [plugin.kinds, plugin.claims, plugin.providesLanguages, plugin.produces].some(field => field !== undefined),
    id => `Missing plugin manifest for ${id}. Declare its category and products.`],
  [plugin => !Object.hasOwn(plugin, 'languages'), id => `Plugin ${id} must pass its language declarations through the manifest loader`],
  [plugin => strings(plugin.kinds) && plugin.kinds.length > 0 && plugin.kinds.every(kind => kinds.has(kind)),
    id => `Invalid categories for plugin ${id}`],
  [plugin => optional(validClaims)(plugin.claims), id => `Invalid file selection for plugin ${id}`],
  [plugin => optional(languages => plugin.kinds.includes('language') && validLanguages(languages))(plugin.providesLanguages),
    id => `Invalid provided languages for plugin ${id}`],
  [plugin => Array.isArray(plugin.produces), id => `Plugin ${id} must declare its products`],
  [plugin => optional(validRules)(plugin.rules), id => `Invalid or duplicate checks for plugin ${id}`],
  [plugin => optional(isSchema)(plugin.config), id => `Invalid configuration schema for plugin ${id}`],
];

const claimChecks: Readonly<Record<string, Check>> = {
  extensions: extensionList, globs: strings, languages: strings, scanOnly: value => typeof value === 'boolean',
};

const languageFields: Fields = [
  ['syntax', optional(isLanguageSyntax)], ['extensions', optional(extensionList)], ['globs', optional(strings)],
  ['measures', optional(validMeasures)],
];

const ruleFields: Fields = [
  ['id', text], ['category', text], ['description', optional(text)], ['measure', optional(text)],
  ['per', optional(value => Array.isArray(value) && value.length === 2 && value.every(text))],
  ['defaults', optional(value => isRecord(value) && Object.entries(value).every(([key, amount]) =>
    ruleDefaults.has(key) && optional(isAmount)(amount)))],
];

const metricFields: Fields = [
  ['id', text], ['label', text], ['unit', oneOf(units)], ['scope', oneOf(scopes)], ['aggregate', oneOf(aggregates)],
  ['better', oneOf(directions)], ['short', optional(text)], ['description', optional(text)], ['group', optional(text)],
  ['bands', optional(isBands)],
];

export function manifestProducts(plugin: Plugin): ReadonlyMap<string, ProductDeclaration> {
  const { id, produces, rules } = manifestDeclarations(plugin);
  const products = new Map<string, ProductDeclaration>();
  const catalog = new Map<string, MetricDescriptor>();
  for (const product of produces) {
    const declaration = productDeclaration(id, product, products);
    addMetrics(catalog, id, declaration.metrics ?? []);
    products.set(declaration.contract, declaration);
  }
  const undeclared = rules?.find(rule => rule.measure !== undefined && !catalog.has(rule.measure));
  if (undeclared) throw new Error(`Check ${undeclared.id} in plugin ${id} references undeclared metric ${undeclared.measure}`);
  const [ratio, invalid] = invalidRatio(catalog) ?? [];
  if (invalid !== undefined) throw new Error(`Ratio ${ratio} in plugin ${id} references invalid component ${invalid}`);
  return products;
}

function manifestDeclarations(plugin: Plugin) {
  const failed = manifestChecks.find(([valid]) => !valid(plugin));
  if (failed) throw new Error(failed[1](plugin.id));
  return plugin;
}

function productDeclaration(plugin: string, product: unknown, products: ReadonlyMap<string, ProductDeclaration>): ProductDeclaration {
  if (!isRecord(product) || !text(product.contract) || !oneOf(persistence)(product.persistence)
    || products.has(product.contract)) throw new Error(`Invalid or duplicate product for plugin ${plugin}`);
  if (!validSchema(product)) throw new Error(`Missing or invalid product schema for ${product.contract} in plugin ${plugin}`);
  if (!optional(value => Array.isArray(value) && value.every(isMetricDescriptor))(product.metrics)) {
    throw new Error(`Invalid metric descriptors for ${product.contract} in plugin ${plugin}`);
  }
  return product as unknown as ProductDeclaration;
}

function validSchema({ contract, persistence: stored, schema, metrics }: Readonly<Record<string, unknown>>): boolean {
  if (schema !== undefined) return isSchema(schema);
  // Only rows need no schema: the core row contracts, or a report product that declares its metrics.
  return stored === 'transient' || rowContracts.has(contract) || (stored === 'report' && metrics !== undefined);
}

function addMetrics(catalog: Map<string, MetricDescriptor>, plugin: string, metrics: readonly MetricDescriptor[]): void {
  for (const metric of metrics) {
    if (catalog.has(metric.id)) throw new Error(`Duplicate metric ${metric.id} in plugin ${plugin}`);
    catalog.set(metric.id, metric);
  }
}

/** The first ratio component that is the ratio itself or names no known metric. */
function invalidRatio(catalog: ReadonlyMap<string, MetricDescriptor>): readonly [ratio: string, component: string] | undefined {
  const components = [...catalog.values()].flatMap(({ id, ratio }) => ratio ? [[id, ratio.of], [id, ratio.over]] as const : []);
  return components.find(([id, component]) => component === id || !(catalog.has(component) || coreMetrics.has(component)));
}

function validClaims(claims: unknown): boolean {
  return isRecord(claims) && Object.entries(claims).every(([key, values]) => Object.hasOwn(claimChecks, key) && claimChecks[key]!(values));
}

function validRules(rules: unknown): boolean {
  return Array.isArray(rules) && rules.every(isRuleDescriptor) && unique(rules.map(rule => rule.id));
}

function validLanguages(values: unknown): boolean {
  return Array.isArray(values) && values.length > 0 && values.every(validLanguage) && unique(values.map(value => value.id));
}

function validLanguage(value: unknown): boolean {
  return isLanguageDisplay(value) && matches(value, languageFields) && [value.extensions, value.globs].some(nonEmpty);
}

function validMeasures(measures: unknown): boolean {
  return strings(measures) && measures.every(measure => (structureMeasures as readonly string[]).includes(measure))
    && (!measures.includes('duplication') || measures.includes('codeLines'));
}

function isRuleDescriptor(value: unknown): value is RuleDescriptor {
  return matches(value, ruleFields);
}

export function isMetricDescriptor(value: unknown): value is MetricDescriptor {
  return matches(value, metricFields) && validRatio(value);
}

function validRatio({ unit, ratio }: Readonly<Record<string, unknown>>): boolean {
  return ratio === undefined || (unit === 'ratio' && isRecord(ratio) && text(ratio.of) && text(ratio.over));
}

function isBands(value: unknown): boolean {
  return Array.isArray(value) && value.length === 4
    && value.every((limit, index, array) => typeof limit === 'number' && Number.isFinite(limit) && (index === 0 || limit > array[index - 1]));
}

function isAmount(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isSchema(value: unknown): boolean {
  return typeof value === 'boolean' || isRecord(value);
}

function matches(value: unknown, fields: Fields): value is Record<string, unknown> {
  return isRecord(value) && fields.every(([key, check]) => check(value[key]));
}

function oneOf(options: ReadonlySet<string>): Check {
  return value => text(value) && options.has(value);
}

function optional(check: Check): Check {
  return value => value === undefined || check(value);
}

function nonEmpty(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0;
}

function isExtension(value: string): boolean {
  return /^\.[\w-]+$/.test(value);
}

function extensionList(value: unknown): boolean {
  return strings(value) && value.every(isExtension);
}

function strings(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every(text) && unique(value);
}

function unique(values: readonly unknown[]): boolean {
  return new Set(values).size === values.length;
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}
