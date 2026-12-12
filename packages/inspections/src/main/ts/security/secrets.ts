import {
  authorFindingResult as findingResult, type AuthorFinding as Finding,
  type AuthorFindingResult as FindingResult, bundledPlugin, pluginManifestSchema, sourceFile,
} from '@repometry/core/internal/inspection-plugin.js';
import { assignedSecret, genericRule, ignoreMarker, isPlaceholder, lineRules } from './secret-rules.js';
import type { Level, LineContext } from './secret-rules.js';

export { ignoreMarker } from './secret-rules.js';

/** Files larger than this are not scanned. */
export const maxScannedBytes = 1024 * 1024;
/** A NUL byte within this prefix marks the file as binary. */
const binaryProbeBytes = 8 * 1024;

const sensitiveRule = { id: 'sensitive-file',
  description: 'Flags files that usually hold credentials: .env and .env.* except .env.example, .env.sample and .env.template, '
    + '*.pem and *.key unless they hold only public certificates or keys, *.p12, *.pfx, id_rsa, id_dsa, id_ecdsa, id_ed25519, '
    + `.git-credentials, and .npmrc or .pypirc with a literal auth token; ${ignoreMarker} on the first line skips the file.` };

const secretRules = [...lineRules.map(({ id, description }) => ({ id, description })), genericRule, sensitiveRule];

const namedKinds = new Map([...['id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519'].map(name => [name, 'SSH private key file'] as const),
  ['.git-credentials', 'Git credential store']]);
const envTemplates = new Set(['example', 'sample', 'template']);
const publicPem = /^(?:(?:TRUSTED |X509 )?CERTIFICATE|(?:NEW )?CERTIFICATE REQUEST|X509 CRL|(?:RSA |SSH2 )?PUBLIC KEY|PKCS7|CMS|(?:DH|EC) PARAMETERS)$/;
const npmAuth = /(?:^|:)_(?:authToken|auth|password)\s*=\s*["']?([^\s"']+)/;
const pypiPassword = /^\s*password\s*[:=]\s*(\S+)/i;
const configLiterals = new Map([['.npmrc', { pattern: npmAuth, kind: 'npm configuration with an auth token' }],
  ['.pypirc', { pattern: pypiPassword, kind: 'PyPI configuration with a password' }]]);

function extension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
}

function onlyPublicPem(lines: readonly string[]): boolean {
  const labels = lines.flatMap(line => [...line.matchAll(/-----BEGIN ([A-Z0-9 ]+)-----/g)].map(match => match[1]!));
  return labels.length > 0 && labels.every(label => publicPem.test(label));
}

function hasLiteral(lines: readonly string[], pattern: RegExp): boolean {
  return lines.some(line => {
    if (line.includes(ignoreMarker) || /^\s*[#;]/.test(line)) return false;
    const value = pattern.exec(line)?.[1];
    return value !== undefined && !isPlaceholder(value);
  });
}

function keystoreKind(name: string): string | undefined {
  return extension(name) === '.p12' || extension(name) === '.pfx' ? 'PKCS#12 keystore' : undefined;
}

function sensitiveTextKind(name: string, lines: readonly string[]): string | undefined {
  if (name === '.env' || (name.startsWith('.env.') && !envTemplates.has(name.slice(5).toLowerCase()))) return 'environment file';
  if ((extension(name) === '.pem' || extension(name) === '.key') && !onlyPublicPem(lines)) return 'key file';
  const config = configLiterals.get(name);
  if (config !== undefined) return hasLiteral(lines, config.pattern) ? config.kind : undefined;
  return namedKinds.get(name);
}

function finding(rule: string, level: Level, message: string, path: string, line: number): Finding {
  return { check: rule, level, message, path, line, endLine: line };
}

function lineFindings(path: string, context: LineContext): Finding[] {
  const line = context.lines[context.index]!;
  const claimed: (readonly [number, number])[] = [];
  const findings: Finding[] = [];
  for (const rule of lineRules) {
    if (!rule.hint.test(line)) continue;
    for (const match of line.matchAll(rule.pattern)) {
      if (!rule.accept(match, context)) continue;
      claimed.push([match.index ?? 0, (match.index ?? 0) + match[0].length]);
      if (!findings.some(item => item.check === rule.id)) findings.push(finding(rule.id, rule.level, rule.message, path, context.index + 1));
    }
  }
  const kind = /pass|pwd|secret|token|key/i.test(line) ? assignedSecret(line, claimed) : undefined;
  if (kind !== undefined) findings.push(finding(genericRule.id, 'medium', `Likely hard-coded ${kind}`, path, context.index + 1));
  return findings;
}

/** Scans one file. Secret values never reach a finding: messages name only the kind of secret. */
function scanSecrets(path: string, bytes: Uint8Array): Finding[] {
  if (bytes.length > maxScannedBytes) return [];
  const name = path.slice(path.lastIndexOf('/') + 1);
  const file = (kind: string) => finding(sensitiveRule.id, 'medium', `Sensitive file: ${kind}`, path, 1);
  if (bytes.subarray(0, binaryProbeBytes).includes(0)) {
    const kind = keystoreKind(name);
    return kind === undefined ? [] : [file(kind)];
  }
  const lines = new TextDecoder().decode(bytes).split(/\r\n|\r|\n/);
  const findings: Finding[] = [];
  const kind = keystoreKind(name) ?? sensitiveTextKind(name, lines);
  if (kind !== undefined && !lines[0]!.includes(ignoreMarker)) findings.push(file(kind));
  for (let index = 0; index < lines.length; index++) {
    if (!lines[index]!.includes(ignoreMarker)) findings.push(...lineFindings(path, { lines, index }));
  }
  return findings;
}

// The dotfile selector includes credentials stored in hidden files and directories.
const paths = ['**/*', '**/.*'];

export const secrets = {
  ...bundledPlugin({
    schema: pluginManifestSchema, id: 'secrets', version: '1.0.0', category: 'security',
    include: paths,
    checks: secretRules,
    create: () => ({
      produces: [{ contract: findingResult.id, persistence: 'report' }],
      operations: [{
        id: 'scan', role: 'inspection', inputs: { source: sourceFile }, output: findingResult,
        execute(inputs): FindingResult {
          const { path, bytes } = inputs.read('source', sourceFile);
          return { measurements: [], findings: scanSecrets(path, bytes) };
        },
      }],
    }),
  }, { tool: 'secrets', category: 'secret' }),
  claims: { globs: paths, scanOnly: true },
};
