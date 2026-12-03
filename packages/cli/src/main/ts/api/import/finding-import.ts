import { importString, readTextImport } from '../files/bounded.js';
import { repositoryPath } from './repository-path.js';
import { isRecord } from '@repometry/core/internal/engine/plugin.js';
import { digest } from '@repometry/core/internal/model/snapshot.js';
import type { Finding } from '@repometry/core/internal/model/finding.js';

import { scannerText as text } from '@repometry/core/internal/model/scanner-import.js';
import type { FindingInput, Scanner, ImportMetadata } from '@repometry/core/internal/model/scanner-import.js';
import { parseSarif } from './sarif.js';
import { array, object, optionalArray, range, requiredText } from './scanner-json.js';
export { findingImportMethods } from '@repometry/core/internal/model/scanner-import.js';
export type { FindingInput } from '@repometry/core/internal/model/scanner-import.js';

interface Imported {
  readonly findings: readonly Finding[];
  readonly metadata: ImportMetadata;
  readonly evidence: { readonly metadata: ImportMetadata; readonly findings: readonly Finding[] };
}

type Level = Finding['level'];
export type FindingRecord = Finding | null;
export type Parsed = { tools: readonly Scanner[]; items: readonly FindingRecord[]; units: number };
type MapPath = (path: string) => string | null;

export async function importFindings(input: FindingInput, root: string, excludes: (path: string) => boolean,
  knownPaths: ReadonlySet<string> | undefined, readBytes: (path: string) => Promise<Buffer> = readTextImport): Promise<Imported> {
  const bytes = await readBytes(input.file);
  const json = importString(input.file, () => bytes.toString('utf8'));
  let parsed: Parsed;
  try {
    const value: unknown = JSON.parse(json);
    const map = (path: string) => repositoryPath(root, path);
    parsed = input.format === 'sarif' ? parseSarif(value, input.category, root)
      : input.format === 'eslint' ? parseESLint(value, map) : parseOSV(value, map);
  } catch {
    throw new Error(`Invalid ${input.format.toUpperCase()} finding input (${input.category})`);
  }
  const { toolVersion, settingsDigest = null, scope = null } = input;
  if (toolVersion !== undefined && (parsed.tools.length !== 1 || !text(toolVersion))) throw new Error('A scanner version override requires one scanner');
  if (settingsDigest !== null && !/^[a-f0-9]{64}$/.test(settingsDigest)) throw new Error('Invalid scanner configuration digest');
  const tools = toolVersion === undefined ? parsed.tools : [{ name: parsed.tools[0]!.name, version: toolVersion }];
  const { findings, unmapped } = mappedFindings(parsed.items, excludes, knownPaths);
  const metadata = { format: input.format, category: input.category, inputDigest: digest(bytes), tools, settingsDigest, scope,
    imported: findings.length, reported: parsed.items.length, unmapped, units: parsed.units };
  const full = mappedFindings(parsed.items, () => false, knownPaths);
  return { findings, metadata, evidence: { findings: full.findings,
    metadata: { ...metadata, imported: full.findings.length, unmapped: full.unmapped } } };
}

function mappedFindings(items: readonly FindingRecord[], excludes: (path: string) => boolean,
  knownPaths: ReadonlySet<string> | undefined): { findings: Finding[]; unmapped: number } {
  const findings: Finding[] = [];
  let unmapped = 0;
  for (const item of items) {
    if (item?.path && excludes(item.path)) continue;
    if (item === null || (item.path && knownPaths && !knownPaths.has(item.path))) {
      unmapped++;
      continue;
    }
    const related = item.related?.filter(location => !excludes(location.path) && (!knownPaths || knownPaths.has(location.path)));
    findings.push({ ...item, related: related?.length ? related : undefined });
  }
  return { findings, unmapped };
}

function parseESLint(value: unknown, map: MapPath): Parsed {
  const files = array(isRecord(value) ? value.results : value);
  const items = files.flatMap(candidate => {
    const file = object(candidate);
    const path = map(requiredText(file.filePath));
    return array(file.messages).map(value => eslintFinding(value, path));
  });
  return { tools: [{ name: 'eslint', version: null }], items, units: files.length };
}

function eslintFinding(value: unknown, path: string | null): FindingRecord {
  const message = object(value);
  if (path === null) return null;
  return { tool: 'eslint', rule: text(message.ruleId) ?? (message.fatal === true ? 'parse-error' : '(unclassified)'),
    category: 'lint', level: message.severity === 2 ? 'high' : message.severity === 1 ? 'medium' : 'unknown',
    message: requiredText(message.message), path, ...range(message.line, message.endLine) };
}

function parseOSV(value: unknown, map: MapPath): Parsed {
  const report = object(value);
  const sources = report.results === null ? [] : array(report.results);
  const items: FindingRecord[] = [];
  let units = 0;
  for (const value of sources) units += addOsvSourceFindings(value, map, items);
  return { tools: [{ name: 'osv-scanner', version: null }], items, units };
}

function addOsvSourceFindings(value: unknown, map: MapPath, items: FindingRecord[]): number {
  const source = object(value);
  const pathValue = isRecord(source.source) ? text(source.source.path) : undefined;
  const path = pathValue === undefined ? undefined : map(pathValue);
  const packages = array(source.packages);
  for (const candidate of packages) addOsvPackageFindings(candidate, path, items);
  return packages.length;
}

function addOsvPackageFindings(candidate: unknown, path: string | null | undefined, items: FindingRecord[]): void {
  const listed = object(candidate);
  const pkg = object(listed.package);
  const name = requiredText(pkg.name);
  const version = text(pkg.version) ?? text(pkg.commit);
  const message = `Advisory for ${name}${version ? `@${version}` : ''}`;
  const advisories = new Set(optionalArray(listed.vulnerabilities).map(value => requiredText(object(value).id)));
  for (const entry of optionalArray(listed.groups)) {
    const group = object(entry);
    const identifiers = array(group.ids).map(requiredText);
    if (!identifiers.some(id => advisories.has(id))) continue;
    const canonical = advisoryId([...identifiers, ...optionalArray(group.aliases).map(requiredText)]);
    items.push(finding(canonical, scoreLevel(group.max_severity)));
    for (const id of identifiers) advisories.delete(id);
  }
  for (const id of advisories) items.push(finding(id, 'unknown'));

  function finding(rule: string, level: Level): FindingRecord {
    return path === null ? null : { tool: 'osv-scanner', rule, category: 'dependency', level, path, message };
  }
}

function advisoryId(ids: readonly string[]): string {
  const sorted = [...ids].sort();
  return sorted.find(id => id.startsWith('CVE-')) ?? sorted.find(id => id.startsWith('GHSA-')) ?? sorted[0]!;
}

function scoreLevel(value: unknown): Level {
  const numeric = typeof value === 'string' && /^(?:\d+|\d+\.\d+)$/.test(value) ? Number(value) : value;
  if (typeof numeric !== 'number' || !Number.isFinite(numeric) || numeric <= 0 || numeric > 10) return 'unknown';
  return numeric >= 7 ? 'high' : numeric >= 4 ? 'medium' : 'low';
}
