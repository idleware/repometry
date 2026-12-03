import { isRecord } from '@repometry/core/internal/engine/plugin.js';
import { findingResult } from '@repometry/core/internal/engine/author-contracts.js';
import type { Finding, FindingResult } from '@repometry/core/internal/engine/author-contracts.js';
import { bundledPlugin, pluginManifestSchema } from '@repometry/core/internal/engine/plugin-manifest.js';
import { sourceFile } from '@repometry/core/internal/model/snapshot.js';
import { locateJsonSpans, pointer } from '@repometry/core/internal/model/json-spans.js';
import { host, packageLockHits, pnpmLockHits, registryHosts, yarnLockHits } from './npm-lockfile-security.js';

const tool = 'npm-supply-chain';

const ruleDescriptions = {
  'dependency-from-url': 'A package.json dependency is installed from a URL, git repository or tarball instead of a registry version.',
  'dependency-unbounded': 'A package.json dependency accepts any version through "*", "latest" or an empty range.',
  'install-script': 'A package.json declares a preinstall, install or postinstall script that runs whenever the package is installed.',
  'lockfile-insecure-registry': 'A lockfile resolves a package over unencrypted HTTP or git transport.',
  'lockfile-foreign-host': 'A lockfile resolves a package from a host other than the public npm or Yarn registry.',
  'lockfile-missing-integrity': 'A package-lock entry resolved from a registry has no integrity hash.',
} as const;

export type Rule = keyof typeof ruleDescriptions;
export type Level = 'low' | 'medium' | 'high';

/** Above this many hits of one rule in one file, the rest collapse into a single summary finding. */
export const findingsPerRule = 20;

const dependencySections = ['dependencies', 'devDependencies', 'optionalDependencies'] as const;
const installScripts = ['preinstall', 'install', 'postinstall'] as const;
const levelOrder: readonly Level[] = ['low', 'medium', 'high'];
/** A repository page URL such as https://github.com/owner/repo, which npm clones with git. */
const hostedRepository = /^https:\/\/(?:www\.)?(?:github\.com|gitlab\.com|bitbucket\.org)\/[^/?#]+\/[^/?#]+\/?(?:#.*)?$/i;

export interface Hit {
  readonly rule: Rule;
  readonly level: Level;
  readonly message: string;
  readonly line?: number;
  readonly endLine?: number;
}

/** A hit in a JSON file, addressed by its key path until the line locator resolves it. */
export interface JsonHit extends Omit<Hit, 'line' | 'endLine'> {
  readonly at: readonly string[];
}

const paths = ['**/package.json', '**/package-lock.json', '**/npm-shrinkwrap.json', '**/yarn.lock', '**/pnpm-lock.yaml'];

export const npmSupplyChain = {
  ...bundledPlugin({
    schema: pluginManifestSchema, id: tool, version: '1.0.0', category: 'security',
    include: paths,
    checks: Object.entries(ruleDescriptions).map(([id, description]) => ({ id, description })),
    create: () => ({
      produces: [{ contract: findingResult.id, persistence: 'report' }],
      operations: [{
        id: 'scan', role: 'inspection', inputs: { source: sourceFile }, output: findingResult,
        execute(inputs): FindingResult {
          const { path, bytes } = inputs.read('source', sourceFile);
          if (path.split('/').includes('node_modules')) return { measurements: [], findings: [] };
          const name = path.slice(path.lastIndexOf('/') + 1);
          const text = new TextDecoder().decode(bytes);
          const hits = name === 'package.json' ? jsonHits(name, text, manifestHits)
            : name === 'package-lock.json' || name === 'npm-shrinkwrap.json' ? jsonHits(name, text, packageLockHits)
              : name === 'yarn.lock' ? yarnLockHits(text)
                : name === 'pnpm-lock.yaml' ? pnpmLockHits(text) : [];
          return { measurements: [], findings: capped(path, name, hits) };
        },
      }],
    }),
  }, { tool: tool, category: 'dependency' }),
  claims: { globs: paths },
};

function capped(path: string, name: string, hits: readonly Hit[]): Finding[] {
  const byLine = [...hits].sort((left, right) => (left.line ?? 0) - (right.line ?? 0));
  const kept: Hit[] = [];
  const summaries: Finding[] = [];
  for (const rule of Object.keys(ruleDescriptions) as Rule[]) {
    const matching = byLine.filter(hit => hit.rule === rule);
    kept.push(...matching.slice(0, findingsPerRule));
    const rest = matching.slice(findingsPerRule);
    if (rest.length === 0) continue;
    const level = rest.reduce<Level>((worst, hit) => levelOrder.indexOf(hit.level) > levelOrder.indexOf(worst) ? hit.level : worst, 'low');
    summaries.push({ check: rule, level, path,
      message: `${name} has ${matching.length} ${rule} findings; only the first ${findingsPerRule} are listed.` });
  }
  kept.sort((left, right) => (left.line ?? 0) - (right.line ?? 0));
  return [...kept.map(({ rule, level, message, line, endLine }): Finding => ({ check: rule, level, message, path,
    ...(line === undefined ? {} : { line, endLine: endLine ?? line }) })), ...summaries];
}

function jsonHits(name: string, text: string, analyse: (value: unknown) => JsonHit[]): Hit[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`${name} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  const found = analyse(value);
  if (found.length === 0) return [];
  const spans = locateJsonSpans(text, new Set(found.map(hit => pointer(hit.at))), Math.max(...found.map(hit => hit.at.length)));
  return found.map(({ at, ...hit }) => ({ ...hit, ...spans.get(pointer(at)) }));
}

function manifestHits(manifest: unknown): JsonHit[] {
  if (!isRecord(manifest)) return [];
  const hits = dependencySections.flatMap(section => dependencyHits(manifest[section], section));
  const scripts = isRecord(manifest.scripts) ? manifest.scripts : {};
  const owner = typeof manifest.name === 'string' && manifest.name !== '' ? `Package ${manifest.name}` : 'This package';
  for (const script of installScripts) {
    const command = scripts[script];
    if (typeof command !== 'string' || command.trim() === '') continue;
    hits.push({ rule: 'install-script', level: 'medium', at: ['scripts', script],
      message: `${owner} runs a ${script} script on every install: ${JSON.stringify(abbreviate(command.trim(), 80))}.` });
  }
  return hits;
}

function dependencyHits(dependencies: unknown, section: string): JsonHit[] {
  if (!isRecord(dependencies)) return [];
  return Object.entries(dependencies).flatMap(([name, spec]) => {
    const hit = typeof spec === 'string' ? specHit(name, spec.trim()) : undefined;
    return hit ? [{ ...hit, at: [section, name] }] : [];
  });
}

function specHit(name: string, spec: string): Omit<JsonHit, 'at'> | undefined {
  const alias = /^npm:(?:@[^/@\s]+\/)?[^/@\s]+(?:@(.*))?$/.exec(spec);
  const range = alias ? (alias[1] ?? '').trim() : spec;
  if (range === '' || range === '*' || range === 'latest') {
    return { rule: 'dependency-unbounded', level: 'low',
      message: `Dependency ${name} accepts any version (${range === '' ? 'empty range' : JSON.stringify(range)}).` };
  }
  if (alias) return undefined;
  const shown = display(spec);
  const protocol = /^([a-z][a-z0-9+.-]*):\/\//i.exec(spec)?.[1]?.toLowerCase();
  if (protocol === 'http') {
    return { rule: 'dependency-from-url', level: 'high', message: `Dependency ${name} is downloaded over plain HTTP from ${shown}.` };
  }
  if (protocol === 'git' || protocol === 'git+http') {
    return { rule: 'dependency-from-url', level: 'high',
      message: `Dependency ${name} is fetched over unencrypted ${protocol}:// from ${shown}.` };
  }
  return remoteSpecHit(name, spec, shown, protocol);
}

function remoteSpecHit(name: string, spec: string, shown: string, protocol: string | undefined): Omit<JsonHit, 'at'> | undefined {
  const git = isGitSpec(spec, protocol);
  const tarball = !git && protocol === 'https';
  if (!git && !tarball) return undefined;
  const commit = /#([0-9a-f]{40})$/i.exec(spec)?.[1]
    ?? (tarball ? /^[^?#]*\/([0-9a-f]{40})(?:\.(?:tar\.gz|tgz|zip))?(?:[/?#]|$)/i.exec(spec)?.[1] : undefined);
  if (commit) {
    return { rule: 'dependency-from-url', level: 'low',
      message: `Dependency ${name} bypasses the registry but is pinned to commit ${commit.slice(0, 12)} of ${shown}.` };
  }
  if (tarball && registryHosts.has(host(spec))) {
    return { rule: 'dependency-from-url', level: 'low',
      message: `Dependency ${name} names a registry tarball URL instead of a version range: ${shown}.` };
  }
  return { rule: 'dependency-from-url', level: 'high',
    message: `Dependency ${name} follows ${git ? 'git source' : 'remote tarball'} ${shown} without a pinned commit.` };
}

function isGitSpec(spec: string, protocol: string | undefined): boolean {
  return Boolean(protocol?.startsWith('git+') || /^(?:github|gitlab|bitbucket|gist):/i.test(spec)
    || /^[\w.-]+@[\w.-]+:(?!\/\/)/.test(spec) || isGitHubShorthand(spec)
    || (protocol === 'https' && (/\.git(?:#|$)/i.test(spec) || hostedRepository.test(spec))));
}

/** npm reads `owner/repo` and `owner/repo#ref` as GitHub repositories; paths start with `.`, `/` or `~/`. */
function isGitHubShorthand(spec: string): boolean {
  return /^(?![.~])[^\s@:/#\\]+\/[^\s@:/#\\]+(?:#\S*)?$/.test(spec);
}

/** A URL fit for a report: no credentials, no query string, bounded length. */
function display(url: string): string {
  return abbreviate(url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/?#]*@/i, '$1').replace(/\?[^#]*/, ''), 100);
}

function abbreviate(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}
