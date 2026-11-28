import { isRecord } from '@repometry/core/internal/engine/plugin.js';
import spdx from '../../../resources/licenses/spdx.json' with { type: 'json' };
import { maxLicenseLength } from './dependencies.js';

export const licenseListVersion = spdx.version;
export const presets = ['open-source', 'weak-copyleft', 'permissive'] as const;
type Preset = typeof presets[number];
type Decision = 'allowed' | 'denied' | 'unknown' | 'unclassified';

const catalog = new Map(Object.entries(spdx.licenses).map(([id, flags]) => [id.toLowerCase(),
  { id, open: flags[0] === true || flags[1] === true, kind: flags[2] }]));
const exceptions = new Set(spdx.exceptions.map(id => id.toLowerCase()));
const licenseReference = /^(?:DocumentRef-[A-Za-z0-9.-]+:)?LicenseRef-[A-Za-z0-9.-]+$/i;
const gnuLegacy = /^((?:AGPL|GFDL|GPL|LGPL)-\d\.\d)(\+)?$/i;
const legacyExceptions: Readonly<Record<string, string>> = {
  'gpl-2.0-with-autoconf-exception': 'GPL-2.0-only',
  'gpl-2.0-with-bison-exception': 'GPL-2.0-only',
  'gpl-2.0-with-classpath-exception': 'GPL-2.0-only',
  'gpl-2.0-with-font-exception': 'GPL-2.0-only',
  'gpl-2.0-with-gcc-exception': 'GPL-2.0-only',
  'gpl-3.0-with-autoconf-exception': 'GPL-3.0-only',
  'gpl-3.0-with-gcc-exception': 'GPL-3.0-only',
};
const operators = new Set(['AND', 'OR', 'WITH', '(', ')']);
const expressionToken = /\s+|[()]|(?:[A-Za-z0-9.-]+:)?[A-Za-z0-9.-]+\+?/y;

interface Exception { readonly package: string; readonly reason: string }
export interface PolicyOptions {
  readonly policy?: Preset;
  readonly allow?: readonly string[];
  readonly deny?: readonly string[];
  readonly exceptions?: readonly Exception[];
  readonly dev?: boolean;
}
interface Policy {
  readonly preset: Preset;
  readonly allow: ReadonlySet<string>;
  readonly deny: ReadonlySet<string>;
  readonly exceptions: ReadonlyMap<string, string>;
  readonly dev: boolean;
}

export const policySchema = {
  type: 'object', additionalProperties: false,
  properties: {
    policy: { enum: presets },
    allow: { type: 'array', items: { type: 'string', minLength: 1 }, uniqueItems: true },
    deny: { type: 'array', items: { type: 'string', minLength: 1 }, uniqueItems: true },
    exceptions: { type: 'array', items: { type: 'object', required: ['package', 'reason'], additionalProperties: false,
      properties: { package: { type: 'string', pattern: '\\S' }, reason: { type: 'string', pattern: '\\S' } } } },
    dev: { type: 'boolean' },
  },
} as const;

export function licensePolicy({ policy: preset = 'open-source', allow = [], deny = [], exceptions = [], dev = false }: PolicyOptions = {}): Policy {
  return { preset, allow: policyIds(allow), deny: policyIds(deny),
    exceptions: new Map(exceptions.map(entry => [entry.package.trim(), entry.reason.trim()])), dev };
}

function policyIds(ids: readonly string[]): ReadonlySet<string> {
  return new Set(ids.map(value => {
    const id = canonicalLicense(value.trim());
    if (!id || !catalog.has(id.toLowerCase())) throw new Error('Expected an SPDX license identifier, received ' + JSON.stringify(value));
    return id;
  }));
}

function canonicalLicense(value: string): string | undefined {
  if (value === 'UNLICENSED' || value === 'proprietary') return 'UNLICENSED';
  if (licenseReference.test(value)) return value;
  const normalized = value.toLowerCase();
  const gnu = gnuLegacy.exec(value);
  const historical = legacyExceptions[normalized] ?? (gnu ? gnu[1] + (gnu[2] ? '-or-later' : '-only') : undefined);
  const id = historical?.toLowerCase() ?? normalized;
  return catalog.get(id)?.id ?? (id.endsWith('+') ? catalog.get(id.slice(0, -1))?.id : undefined);
}

export function declaredLicense(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined;
  if (isRecord(value) && typeof value.type === 'string') return declaredLicense(value.type);
  if (!Array.isArray(value) || !value.length) return undefined;
  const choices = value.map(entry => typeof entry === 'string' || isRecord(entry) ? declaredLicense(entry) : undefined);
  return choices.every(choice => choice !== undefined) ? choices.map(choice => '(' + choice + ')').join(' OR ') : undefined;
}

export function licenseDecision(expression: string | undefined, policy: Policy): Decision {
  if (expression === undefined || expression.length > maxLicenseLength) return 'unknown';
  const parsed = tokenize(expression);
  if (parsed === undefined) return 'unknown';
  const tokens = parsed;
  let cursor = 0;
  function operand(depth: number): Decision | undefined {
    if (depth > 64) return undefined;
    const token = tokens[cursor++];
    if (token === '(') {
      const result = composite(depth + 1, 'OR');
      return tokens[cursor++] === ')' ? result : undefined;
    }
    if (token === undefined || operators.has(token)) return undefined;
    if (tokens[cursor] === 'WITH') {
      cursor++;
      const exception = tokens[cursor++];
      if (!exception || !exceptions.has(exception.toLowerCase())) return undefined;
    }
    const id = canonicalLicense(token);
    return id === undefined ? undefined : decide(id, policy);
  }
  function composite(depth: number, operator: 'AND' | 'OR'): Decision | undefined {
    const next = () => operator === 'AND' ? operand(depth) : composite(depth, 'AND');
    let result = next();
    while (result !== undefined && tokens[cursor] === operator) {
      cursor++;
      const right = next();
      if (right === undefined) return undefined;
      result = combine(result, right, operator);
    }
    return result;
  }
  const decision = composite(0, 'OR');
  return cursor === tokens.length ? decision ?? 'unknown' : 'unknown';
}

function tokenize(text: string): string[] | undefined {
  const tokens: string[] = [];
  for (let index = 0; index < text.length; index = expressionToken.lastIndex) {
    expressionToken.lastIndex = index;
    const token = expressionToken.exec(text)?.[0];
    if (!token) return undefined;
    if (token === 'WITH' && (!/\s/.test(text[index - 1] ?? '') || !/\s/.test(text[expressionToken.lastIndex] ?? ''))) return undefined;
    if (token.trim()) tokens.push(token);
  }
  return tokens;
}

function decide(id: string, { preset, allow, deny }: Policy): Decision {
  if (id === 'UNLICENSED') return 'denied';
  const entry = catalog.get(id.toLowerCase());
  if (entry === undefined) return 'unknown';
  const { open, kind } = entry;
  if (kind === 'source-available' || deny.has(id)) return 'denied';
  if (allow.has(id)) return 'allowed';
  if (preset === 'open-source') return open || kind !== undefined ? 'allowed' : 'denied';
  if (kind === undefined) return 'unclassified';
  if (kind === 'permissive' || kind === 'public-domain' || (preset === 'weak-copyleft' && kind === 'weak-copyleft')) return 'allowed';
  return 'denied';
}

function combine(left: Decision, right: Decision, operator: 'AND' | 'OR'): Decision {
  const decisive = operator === 'AND' ? 'denied' : 'allowed';
  if (left === decisive || right === decisive) return decisive;
  if (left === right) return left;
  return left === 'unknown' || right === 'unknown' ? 'unknown' : 'unclassified';
}
