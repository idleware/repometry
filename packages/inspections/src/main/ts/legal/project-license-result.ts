import { type DataContract, type FindingResult, findingResult, isRecord, projectLicenseResultId }
  from '@repometry/core/internal/inspection-plugin.js';

export type DocumentEvidence = { readonly path: string; readonly kind: 'unknown' }
  | { readonly path: string; readonly kind: 'identified'; readonly ids: readonly string[] };

export type ProjectLicenseEvidence = {
  readonly evidence: readonly DocumentEvidence[];
  readonly rootReferences?: readonly string[];
};

export const projectLicenseResultSchema = {
  type: 'object', required: ['findings', 'measurements', 'evidence'],
  properties: {
    findings: { type: 'array' },
    measurements: { type: 'array' },
    rootReferences: { type: 'array', minItems: 1, uniqueItems: true, items: { type: 'string', minLength: 1 } },
    evidence: { type: 'array', items: { type: 'object', required: ['path', 'kind'],
      properties: {
        path: { type: 'string', minLength: 1 },
        kind: { enum: ['identified', 'unknown'] },
        ids: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
      } } },
  },
} as const;

export const projectLicenseResult: DataContract<FindingResult & ProjectLicenseEvidence> = {
  ...findingResult, id: projectLicenseResultId,
  accepts(value): value is FindingResult & ProjectLicenseEvidence {
    if (!findingResult.accepts(value) || !isRecord(value) || !Array.isArray(value.evidence)) return false;
    if (value.rootReferences !== undefined && (!Array.isArray(value.rootReferences) || !value.rootReferences.every(nonEmptyString))) return false;
    return value.evidence.every(isDocumentEvidence);
  },
};

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

function isDocumentEvidence(value: unknown): value is DocumentEvidence {
  if (!isRecord(value) || typeof value.path !== 'string') return false;
  return value.kind === 'unknown' || (value.kind === 'identified' && Array.isArray(value.ids)
    && value.ids.length > 0 && value.ids.every(nonEmptyString));
}
