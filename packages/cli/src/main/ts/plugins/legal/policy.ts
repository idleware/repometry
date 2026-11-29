import type { LicenseKind } from '@repometry/core/internal/model/license-evidence.js';
import { evaluateLicenseExpression } from './expression.js';
import type { Decision } from './expression.js';
import { canonicalLicense, catalog } from './spdx-catalog.js';

export { licenseListVersion } from './spdx-catalog.js';
export const presets = ['open-source', 'weak-copyleft', 'permissive', 'osi-approved'] as const;
type Preset = typeof presets[number];


interface Exception { readonly package: string; readonly reason: string }
export interface PolicyOptions {
  readonly policy?: Preset;
  readonly allow?: readonly string[];
  readonly deny?: readonly string[];
  readonly exceptions?: readonly Exception[];
}
interface Policy {
  readonly preset: Preset;
  readonly allow: ReadonlySet<string>;
  readonly deny: ReadonlySet<string>;
  readonly exceptions: ReadonlyMap<string, string>;
}

export const policySchema = {
  type: 'object', additionalProperties: false,
  properties: {
    policy: { enum: presets },
    allow: { type: 'array', items: { type: 'string', minLength: 1 }, uniqueItems: true },
    deny: { type: 'array', items: { type: 'string', minLength: 1 }, uniqueItems: true },
    exceptions: { type: 'array', items: { type: 'object', required: ['package', 'reason'], additionalProperties: false,
      properties: { package: { type: 'string', pattern: '\\S' }, reason: { type: 'string', pattern: '\\S' } } } },
  },
} as const;

export function licensePolicy({ policy: preset = 'open-source', allow, deny = [], exceptions = [] }: PolicyOptions = {}): Policy {
  if (preset === 'osi-approved' && allow !== undefined) {
    throw new Error('The osi-approved policy does not accept the allow option. Use exceptions to approve specific packages.');
  }
  const allowed = policyIds(allow ?? []);
  for (const id of allowed) {
    if (catalog.get(id.toLowerCase())?.kind === 'source-available') {
      throw new Error('The allow option cannot approve the source-available license ' + id + '. Use exceptions to approve specific packages.');
    }
  }
  return { preset, allow: allowed, deny: policyIds(deny),
    exceptions: new Map(exceptions.map(entry => [entry.package.trim(), entry.reason.trim()])) };
}

function policyIds(ids: readonly string[]): ReadonlySet<string> {
  return new Set(ids.map(value => {
    const id = canonicalLicense(value.trim());
    if (!id || !catalog.has(id.toLowerCase())) throw new Error('Expected an SPDX license identifier, received ' + JSON.stringify(value));
    return id;
  }));
}

export function licenseDecision(expression: string | undefined, policy: Policy): Decision {
  return evaluateLicenseExpression(expression, id => decide(id, policy));
}

export function licenseKind(expression: string | undefined): LicenseKind {
  const approved = evaluateLicenseExpression(expression, id => catalog.get(id.toLowerCase())?.osiApproved ? 'allowed' : 'unknown');
  if (approved === 'allowed') return 'osi';
  const recognized = evaluateLicenseExpression(expression, id =>
    id === 'UNLICENSED' || catalog.has(id.toLowerCase()) ? 'allowed' : 'unknown');
  return recognized === 'allowed' ? 'other' : 'unknown';
}

export function isSpdxLicenseExpression(expression: string): boolean {
  return evaluateLicenseExpression(expression, () => 'allowed') === 'allowed';
}

export function matchesLicenseExpression(expression: string, documented: ReadonlySet<string>): boolean {
  return evaluateLicenseExpression(expression, id => documented.has(id) ? 'allowed' : 'denied') === 'allowed';
}

function decide(id: string, { preset, allow, deny }: Policy): Decision {
  if (id === 'UNLICENSED' || deny.has(id)) return 'denied';
  const entry = catalog.get(id.toLowerCase());
  if (entry === undefined) return 'unknown';
  if (preset === 'osi-approved') return entry.osiApproved ? 'allowed' : 'denied';
  if (entry.kind === 'source-available') return 'denied';
  if (allow.has(id)) return 'allowed';
  return decideClass(entry, preset);
}

function decideClass({ open, kind }: NonNullable<ReturnType<typeof catalog.get>>, preset: Exclude<Preset, 'osi-approved'>): Decision {
  if (preset === 'open-source') return open || kind !== undefined ? 'allowed' : 'denied';
  if (kind === undefined) return 'unclassified';
  const allowed = kind === 'permissive' || kind === 'public-domain' || (preset === 'weak-copyleft' && kind === 'weak-copyleft');
  return allowed ? 'allowed' : 'denied';
}
