import { isRecord } from '@repometry/core/internal/inspection-plugin.js';
import type { Hit, JsonHit, Rule, Level } from './npm-supply-chain.js';

export const registryHosts = new Set(['registry.npmjs.org', 'registry.yarnpkg.com']);
const insecureProtocols = new Set(['http', 'git', 'git+http']);

/** A registry problem with a resolved URL; the caller names the package. */
interface Issue {
  readonly rule: Rule;
  readonly level: Level;
  readonly says: string;
}

export function packageLockHits(lock: unknown): JsonHit[] {
  if (!isRecord(lock) || !isRecord(lock.packages)) return [];
  return Object.entries(lock.packages).flatMap(([key, entry]) => packageLockEntryHits(key, entry));
}

function packageLockEntryHits(key: string, entry: unknown): JsonHit[] {
  if (key === '' || !isRecord(entry) || entry.link === true || typeof entry.resolved !== 'string') return [];
  const marker = key.lastIndexOf('node_modules/');
  const name = marker < 0 ? key : key.slice(marker + 'node_modules/'.length);
  const url = entry.resolved;
  const hits: JsonHit[] = registryIssues(url).map(({ rule, level, says }) => ({
    rule, level, message: `Package ${name} ${says}.`, at: ['packages', key, 'resolved'],
  }));
  if (missingIntegrity(url, entry.integrity)) hits.push({ rule: 'lockfile-missing-integrity', level: 'medium',
    at: ['packages', key], message: `Package ${name} resolves from ${host(url)} without an integrity hash.` });
  return hits;
}

function missingIntegrity(url: string, integrity: unknown): boolean {
  return /^https?:\/\//i.test(url) && (typeof integrity !== 'string' || integrity.trim() === '');
}

export function yarnLockHits(text: string): Hit[] {
  const hits: Hit[] = [];
  let name: string | undefined;
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (line.trim() === '' || line.startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      name = yarnHeader(line);
      continue;
    }
    if (name !== undefined) addYarnEntryHits(hits, name, line, index + 1);
  }
  return hits;
}

function yarnHeader(line: string): string | undefined {
  return line.endsWith(':') && !line.startsWith('__metadata') ? selectorName(line.slice(0, -1)) : undefined;
}

function addYarnEntryHits(hits: Hit[], name: string, line: string, number: number): void {
  const field = /^ {2}(?:resolved|resolution:)\s+(.+?)\s*$/.exec(line);
  const url = field ? urlIn(unquote(field[1]!)) : undefined;
  if (url === undefined) return;
  for (const { rule, level, says } of registryIssues(url)) {
    hits.push({ rule, level, message: `Package ${name} ${says}.`, line: number });
  }
}

/** The package name of a yarn.lock entry header such as `"@scope/name@^1.0.0", "@scope/name@^1.1.0"`. */
function selectorName(header: string): string {
  const first = unquote(header.split(',')[0]!.trim());
  const at = first.indexOf('@', 1);
  return at > 0 ? first.slice(0, at) : first;
}

type PnpmEntry = { name: string; issues: (Issue & { line: number })[] };

export function pnpmLockHits(text: string): Hit[] {
  const hits: Hit[] = [];
  let section = '';
  let entry: PnpmEntry | undefined;
  let block = false;
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      addPnpmEntryHits(hits, entry);
      entry = undefined;
      section = line.slice(0, Math.max(0, line.indexOf(':')));
      continue;
    }
    if (section !== 'packages') continue;
    const header = /^ {2}(\S.*?):\s*$/.exec(line);
    if (header) {
      addPnpmEntryHits(hits, entry);
      entry = { name: pnpmName(unquote(header[1]!)), issues: [] };
      block = false;
      continue;
    }
    block = pnpmEntryLine(entry, line, index + 1, block);
  }
  addPnpmEntryHits(hits, entry);
  return hits;
}

function addPnpmEntryHits(hits: Hit[], entry: PnpmEntry | undefined): void {
  if (entry === undefined) return;
  for (const { rule, level, says, line } of entry.issues) {
    hits.push({ rule, level, message: `Package ${entry.name} ${says}.`, line });
  }
}

function pnpmEntryLine(entry: PnpmEntry | undefined, line: string, lineNumber: number, block: boolean): boolean {
  const nested = block ? /^ {6,}[\w-]+:\s*(.+)$/.exec(line) : null;
  if (nested) {
    addPnpmRegistryIssues(entry, nested[1]!, lineNumber);
    return true;
  }
  const named = /^ {4}name:\s*(.+?)\s*$/.exec(line);
  if (named && entry) entry.name = unquote(named[1]!);
  const inline = /^ {4}resolution:\s*\{(.*)\}\s*$/.exec(line);
  for (const pair of inline ? inline[1]!.split(/,\s*/) : []) {
    addPnpmRegistryIssues(entry, pair.slice(pair.indexOf(':') + 1), lineNumber);
  }
  return /^ {4}resolution:\s*$/.test(line);
}

function addPnpmRegistryIssues(entry: PnpmEntry | undefined, value: string, line: number): void {
  const url = urlIn(unquote(value.trim()));
  if (!entry || url === undefined) return;
  for (const issue of registryIssues(url)) {
    if (!entry.issues.some(known => known.rule === issue.rule)) entry.issues.push({ ...issue, line });
  }
}

/** The package name in a pnpm `packages` key: `/name/1.0.0` (v5), `/name@1.0.0` (v6) or `name@1.0.0(peer)` (v9). */
function pnpmName(key: string): string {
  const [first = '', second = ''] = key.replace(/^\//, '').split('/');
  const bare = (segment: string): string => segment.replace(/[@(].*$/, '');
  return first.startsWith('@') ? `${first}/${bare(second)}` : bare(first);
}

function registryIssues(url: string): Issue[] {
  const protocol = /^([a-z][a-z0-9+.-]*):\/\//i.exec(url)?.[1]?.toLowerCase();
  const where = host(url);
  if (protocol === undefined || where === '' || protocol.endsWith('file')) return [];
  const issues: Issue[] = [];
  if (insecureProtocols.has(protocol)) {
    issues.push({ rule: 'lockfile-insecure-registry', level: 'high', says: `is downloaded over unencrypted ${protocol}:// from ${where}` });
  }
  if (!registryHosts.has(where)) {
    issues.push({ rule: 'lockfile-foreign-host', level: 'medium', says: `resolves from ${where} instead of the npm registry` });
  }
  return issues;
}

export function host(url: string): string {
  return /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/?#]*@)?(\[[^\]]*\]|[^/:?#]*)/i.exec(url)?.[1]?.toLowerCase() ?? '';
}

function urlIn(value: string): string | undefined {
  return /[a-z][a-z0-9+.-]*:\/\/\S+/i.exec(value)?.[0];
}

function unquote(value: string): string {
  return value.replace(/^["']|["']$/g, '');
}
