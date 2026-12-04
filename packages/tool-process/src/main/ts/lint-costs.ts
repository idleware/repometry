/** Options of a linter plugin: the minutes an issue of a rule costs, by the rule's name in the report. */
export const lintOptions = {
  type: 'object', additionalProperties: false,
  properties: { costs: { type: 'object', additionalProperties: { type: 'integer', minimum: 1 } } },
} as const;

/** Adds the configured costs. An issue with a cost counts toward technical debt; the others don't. */
export function withCosts<T extends { readonly findings: readonly { readonly check: string }[] }>(result: T, options: unknown): T {
  const costs = new Map(Object.entries((options as { costs?: Record<string, number> } | undefined)?.costs ?? {}));
  return { ...result, findings: result.findings.map(finding => {
    const effortMinutes = costs.get(finding.check);
    return effortMinutes === undefined ? finding : { ...finding, effortMinutes };
  }) };
}
