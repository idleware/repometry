import { licenseImportFormats } from '@repometry/core/internal/model/license-evidence.js';
import type { LicenseInput } from '@repometry/core/internal/model/license-evidence.js';
import { resolve } from 'node:path';
import type { FindingInput } from '../api/import/finding-import.js';

const scanners = {
  sarif: { format: 'sarif', category: 'lint' },
  'sarif-security': { format: 'sarif', category: 'security' },
  'sarif-secrets': { format: 'sarif', category: 'secret' },
  eslint: { format: 'eslint', category: 'lint' },
  osv: { format: 'osv', category: 'dependency' },
} as const;

export const importerIds = ['lcov', 'go-cover', 'cobertura', ...Object.keys(scanners), ...licenseImportFormats];

/** Typed imports resolve against the invocation directory, imports from the config against the repository root. */
export function readInputs(base: string, inputs: readonly string[]) {
  const lcov: string[] = [];
  const goCover: string[] = [];
  const cobertura: string[] = [];
  const findings: FindingInput[] = [];
  const licenseInputs: LicenseInput[] = [];
  const coverageInputs = new Map([['lcov', lcov], ['go-cover', goCover], ['cobertura', cobertura]]);
  for (const value of inputs) {
    const { format, file } = importInput(base, value);
    const coverage = coverageInputs.get(format);
    if (coverage !== undefined) coverage.push(file);
    else if (format === 'cyclonedx' || format === 'spdx') licenseInputs.push({ format, file });
    else findings.push(scannerInput(format, file));
  }
  return { lcov: lcov.length ? lcov : undefined, goCover: goCover.length ? goCover : undefined,
    cobertura: cobertura.length ? cobertura : undefined, findings, ...(licenseInputs.length ? { licenseInputs } : {}) };
}

function importInput(base: string, value: string) {
  const equal = value.indexOf('=');
  const format = value.slice(0, equal);
  const file = value.slice(equal + 1);
  if (equal < 1 || !/^[a-z][a-z0-9-]*$/.test(format) || file === '') throw new Error('Use --import FORMAT=PATH');
  return { format, file: resolve(base, file) };
}

function scannerInput(format: string, file: string): FindingInput {
  if (!Object.hasOwn(scanners, format)) throw new Error('Unknown import format: ' + format + '. Choose ' + importerIds.join(', ') + '.');
  return { ...scanners[format as keyof typeof scanners], file };
}
