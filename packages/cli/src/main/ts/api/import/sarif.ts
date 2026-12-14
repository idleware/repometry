import { sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isRecord } from '@repometry/core/internal/engine/plugin.js';
import type { Finding, FindingLocation } from '@repometry/core/internal/model/finding.js';
import type { Scanner } from '@repometry/core/internal/model/scanner-import.js';
import { uniqueScanners, scannerText as text } from '@repometry/core/internal/model/scanner-import.js';
import type { FindingRecord, Parsed } from './finding-import.js';
import { repositoryPath } from './repository-path.js';
import { array, object, optionalArray, range, requiredText, safeIndex } from './scanner-json.js';

type ObjectValue = Record<string, unknown>;
type SarifCategory = 'lint' | 'security' | 'secret';

export function parseSarif(value: unknown, category: SarifCategory, root: string): Parsed {
  const report = object(value);
  if (report.version !== '2.1.0') throw new Error('Unknown SARIF version');
  const runs = array(report.runs);
  const tools: Scanner[] = [];
  const items: FindingRecord[] = [];
  for (const value of runs) tools.push(sarifRun(value, category, root, items));
  return { tools: uniqueScanners(tools), items, units: runs.length };
}

function sarifRun(value: unknown, category: SarifCategory, root: string, items: FindingRecord[]): Scanner {
  const run = object(value);
  const driver = object(object(run.tool).driver);
  const tool = requiredText(driver.name);
  const scanner = { name: tool, version: text(driver.semanticVersion) ?? text(driver.version) ?? null };
  const rules = optionalArray(driver.rules);
  // Keyed by text, so a result without a rule ID finds nothing.
  const rulesById: ReadonlyMap<string | undefined, unknown> = new Map(rules.filter(isRecord).flatMap(rule => {
    const id = text(rule.id);
    return id === undefined ? [] : [[id, rule] as const];
  }));
  const artifacts = optionalArray(run.artifacts);
  const bases = isRecord(run.originalUriBaseIds) ? run.originalUriBaseIds : {};
  if (optionalArray(run.invocations).some(invocation => object(invocation).executionSuccessful === false)) {
    throw new Error('SARIF run reports an execution failure');
  }
  for (const candidate of optionalArray(run.results)) {
    const result = object(candidate);
    if (ignoredSarifResult(result)) continue;
    const indexed = safeIndex(result.ruleIndex) ? rules[result.ruleIndex] : undefined;
    const descriptor = isRecord(indexed) ? indexed : rulesById.get(text(result.ruleId));
    const message = category === 'secret' ? 'Potential secret reported by a scanner' : sarifMessage(result.message);
    const locations = optionalArray(result.locations).map(location => sarifLocation(location, artifacts, bases, root));
    items.push(sarifFinding(result, descriptor, { tool, category, message }, locations));
  }
  return scanner;
}

function ignoredSarifResult(result: ObjectValue): boolean {
  if (result.kind !== undefined && result.kind !== 'fail') return true;
  return optionalArray(result.suppressions).some(suppression => {
    const status = object(suppression).status;
    return status === undefined || status === 'accepted';
  });
}

function sarifFinding(result: ObjectValue, descriptor: unknown, source: Pick<Finding, 'tool' | 'category' | 'message'>,
  locations: readonly (ReturnType<typeof sarifLocation>)[]): FindingRecord {
  const primary = locations.find(location => location && location.path !== null);
  if (!primary && locations.some(location => location?.path === null)) return null;
  const related = locations.filter((location): location is FindingLocation => location !== primary && location !== undefined
    && location.path !== null && location.line !== undefined && location.endLine !== undefined);
  const rule = isRecord(descriptor) ? descriptor : {};
  const configuration = isRecord(rule.defaultConfiguration) ? rule.defaultConfiguration : {};
  return { tool: source.tool, rule: text(result.ruleId) ?? text(rule.id) ?? '(unclassified)', category: source.category,
    level: lookupLevel(result.level ?? configuration.level), message: source.message,
    ...(primary?.path && { ...primary, path: primary.path }), related };
}

function sarifMessage(value: unknown): string {
  const message = object(value);
  return text(message.text) ?? text(message.markdown) ?? text(message.id) ?? '(missing message)';
}

function sarifLocation(value: unknown, artifacts: readonly unknown[], bases: ObjectValue, root: string):
  { path: string | null; line?: number; endLine?: number } | undefined {
  const location = object(value);
  const physical = location.physicalLocation;
  if (!isRecord(physical) || !isRecord(physical.artifactLocation)) return;
  const artifact = physical.artifactLocation;
  const stored = safeIndex(artifact.index) ? artifacts[artifact.index] : undefined;
  const fallback = isRecord(stored) && isRecord(stored.location) ? stored.location : {};
  const uri = text(artifact.uri) ?? text(fallback.uri);
  if (!uri) return { path: null };
  const baseId = text(artifact.uriBaseId) ?? text(fallback.uriBaseId);
  const base = pathToFileURL(`${root}${sep}`);
  const resolvedBase = baseId ? sarifBase(baseId, bases, base, new Set()) : base;
  const file = fileLocation(uri, resolvedBase);
  const path = file === null ? null : repositoryPath(root, file);
  const source = isRecord(physical.region) ? physical.region : {};
  return { path, ...range(source.startLine, source.endLine) };
}

function sarifBase(id: string, bases: ObjectValue, fallback: URL, visited: Set<string>): URL | null {
  if (visited.has(id)) return null;
  if (!Object.hasOwn(bases, id)) return id === '%SRCROOT%' ? fallback : null;
  visited.add(id);
  const item = object(bases[id]);
  const uri = text(item.uri);
  const parent = text(item.uriBaseId);
  const base = parent ? sarifBase(parent, bases, fallback, visited) : fallback;
  const file = uri && fileLocation(uri, base);
  return file ? pathToFileURL(file) : null;
}

function fileLocation(uri: string, base: URL | null): string | null {
  try {
    const url = base === null ? new URL(uri) : new URL(uri, base);
    if (url.protocol !== 'file:' || url.search !== '' || url.hash !== '') return null;
    return fileURLToPath(url);
  } catch {
    return null;
  }
}

function lookupLevel(value: unknown): Finding['level'] {
  return value === 'error' ? 'high' : value === 'warning' ? 'medium' : value === 'note' ? 'low' : 'unknown';
}
