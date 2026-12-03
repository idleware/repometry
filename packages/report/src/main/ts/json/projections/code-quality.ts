import { createHash } from 'node:crypto';
import type { Finding } from '@repometry/core/internal/model/finding.js';
import { isSourcePathname } from '@repometry/core/internal/ports/source-provider.js';

const severity = { low: 'minor', medium: 'major', high: 'critical', critical: 'blocker', unknown: 'info' } as const;

export function codeQuality(findings: readonly Finding[]) {
  const identities = new Map<string, number>();
  return findings.flatMap(({ path, line, tool, rule, level, message, anchor }) => {
    if (!path || !isSourcePathname(path) || line === undefined || !Number.isSafeInteger(line) || line < 1) return [];
    // A moved issue keeps its identity. Repeated matches at the same anchor get distinct fingerprints.
    const identity = JSON.stringify([path, tool, rule, anchor ?? message]);
    const occurrence = (identities.get(identity) ?? 0) + 1;
    identities.set(identity, occurrence);
    return [{
      description: message,
      check_name: tool + '/' + rule,
      fingerprint: createHash('sha256').update(identity + '\0' + occurrence).digest('hex'),
      severity: severity[level],
      location: { path, lines: { begin: line } },
    }];
  });
}
