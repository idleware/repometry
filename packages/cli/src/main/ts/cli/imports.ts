import { licenseImportFormats } from '@repometry/core/internal/model/license-evidence.js';
import type { LicenseInput } from '@repometry/core/internal/model/license-evidence.js';
import { resolve } from 'node:path';
import type { FindingInput } from '../api/import/finding-import.js';
import { configuredPath } from './config-path.js';

const scanners = {
  sarif: { format: 'sarif', category: 'lint' },
  'sarif-security': { format: 'sarif', category: 'security' },
  'sarif-secrets': { format: 'sarif', category: 'secret' },
  eslint: { format: 'eslint', category: 'lint' },
  osv: { format: 'osv', category: 'dependency' },
} as const;

export const importerIds = ['lcov', 'go-cover', 'cobertura', 'jacoco', ...Object.keys(scanners), ...licenseImportFormats];

export function readInputs(base: string, inputs: readonly string[]) {
  return classifyInputs(inputs.map(value => {
    const { format, file } = importInput(value);
    return { format, file: resolve(base, file) };
  }));
}

export async function readConfiguredInputs(root: string, inputs: readonly string[], remote = false) {
  return classifyInputs(await Promise.all(inputs.map(async value => {
    const { format, file } = importInput(value);
    return { format, file: await configuredPath(root, file, 'imports', remote) };
  })));
}

function classifyInputs(inputs: readonly { format: string; file: string }[]) {
  const lcov: string[] = [];
  const goCover: string[] = [];
  const cobertura: string[] = [];
  const jacoco: string[] = [];
  const findings: FindingInput[] = [];
  const licenseInputs: LicenseInput[] = [];
  const coverageInputs = new Map([['lcov', lcov], ['go-cover', goCover], ['cobertura', cobertura], ['jacoco', jacoco]]);
  for (const { format, file } of inputs) {
    const coverage = coverageInputs.get(format);
    if (coverage !== undefined) coverage.push(file);
    else if (format === 'cyclonedx' || format === 'spdx') licenseInputs.push({ format, file });
    else findings.push(scannerInput(format, file));
  }
  return { lcov: lcov.length ? lcov : undefined, goCover: goCover.length ? goCover : undefined,
    cobertura: cobertura.length ? cobertura : undefined, ...(jacoco.length ? { jacoco } : {}), findings, ...(licenseInputs.length ? { licenseInputs } : {}) };
}

function importInput(value: string) {
  const equal = value.indexOf('=');
  const format = value.slice(0, equal);
  const file = value.slice(equal + 1);
  if (equal < 1 || !/^[a-z][a-z0-9-]*$/.test(format) || file === '') throw new Error('Use --import FORMAT=PATH');
  return { format, file };
}

function scannerInput(format: string, file: string): FindingInput {
  if (!Object.hasOwn(scanners, format)) throw new Error('Unknown import format: ' + format + '. Choose ' + importerIds.join(', ') + '.');
  return { ...scanners[format as keyof typeof scanners], file };
}
