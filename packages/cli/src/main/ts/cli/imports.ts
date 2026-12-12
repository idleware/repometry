import { licenseImportFormats } from '@repometry/core/internal/model/license-evidence.js';
import type { LicenseInput } from '@repometry/core/internal/model/license-evidence.js';
import { resolve } from 'node:path';
import type { FindingInput } from '../api/import/finding-import.js';
import type { CoverageInputs } from '../api/import/lcov-files.js';
import { coverageImportFormats } from '../api/import/lcov-files.js';
import { configuredPath } from './config-path.js';
import type { Invocation } from './arguments.js';

const scanners = {
  sarif: { format: 'sarif', category: 'lint' },
  'sarif-security': { format: 'sarif', category: 'security' },
  'sarif-secrets': { format: 'sarif', category: 'secret' },
  eslint: { format: 'eslint', category: 'lint' },
  osv: { format: 'osv', category: 'dependency' },
} as const;

export const importerIds = [...coverageImportFormats.keys(), ...Object.keys(scanners), ...licenseImportFormats];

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
  const coverage: Partial<Record<keyof CoverageInputs, string[] | undefined>> = { lcov: undefined, goCover: undefined, cobertura: undefined };
  const findings: FindingInput[] = [];
  const licenseInputs: LicenseInput[] = [];
  for (const { format, file } of inputs) {
    const field = coverageImportFormats.get(format);
    if (field !== undefined) (coverage[field] ??= []).push(file);
    else if (format === 'cyclonedx' || format === 'spdx') licenseInputs.push({ format, file });
    else findings.push(scannerInput(format, file));
  }
  return { ...coverage, findings, ...(licenseInputs.length ? { licenseInputs } : {}) };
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

export function inspectionInputs(input: Invocation, root: string, directory: string, configured: readonly string[]) {
  const imports = input.many('import');
  if (imports.length && !input.remote) return readInputs(directory, imports);
  return readConfiguredInputs(root, imports.length ? imports : configured, input.remote);
}
