import { readTextImport } from '../api/files/bounded.js';
import { isRecord } from '@repometry/core/internal/engine/plugin.js';
import { recordIgnoreRules } from '@repometry/core/internal/profile/ignore.js';
import type { FindingIgnoreRule } from '@repometry/core/internal/model/finding-ignore.js';
import type { LicenseInput } from '@repometry/core/internal/model/license-evidence.js';
import { debtModel } from '@repometry/core/internal/model/quality-summary.js';
import type { FindingInput } from '@repometry/core/internal/model/scanner-import.js';
import { digest, sourceDirectoriesExcluded } from '@repometry/core/internal/model/snapshot.js';
import { maxSourceBytes } from '@repometry/core/internal/model/source.js';
import { defaultSourceExclusions, generatedSourcePolicy, normalizeExclusions } from '@repometry/core/internal/profile/exclusions.js';
import { duplicationSettings, structuralRules } from '@repometry/core/internal/profile/maintainability.js';
import { pluginIdentity } from '@repometry/core/internal/usecases/analysis/history-cache.js';
import type { ParserOrder } from '@repometry/core/internal/usecases/analysis/parser-order.js';
import { pluginRegistration } from '@repometry/core/internal/usecases/analysis/registered-plugin.js';
import type { RegisteredPlugin } from '@repometry/core/internal/usecases/analysis/registered-plugin.js';
import type { CoverageInputs } from '../api/import/lcov-files.js';
import { hasCoverageInputs } from '../api/import/lcov-files.js';
import { readLicenseImports } from '../api/import/license-import.js';
import { registeredPlugins } from './built-ins.js';
import { profileForConfiguredPlugins } from './inspect.js';

/** Identifies the inputs of a commit inspection, including configured plugins that did not run. */
export function inspectionProfileKey({ plugins, parsers, ignore }: { plugins: readonly RegisteredPlugin[]; parsers?: ParserOrder;
  ignore: readonly FindingIgnoreRule[] }, exclude: readonly string[]): string {
  const identity = [
    'commit-inspection/v2', process.version, profileForConfiguredPlugins(plugins.map(({ id }) => id)),
    [...normalizeExclusions(exclude)].sort(), sourceDirectoriesExcluded, defaultSourceExclusions, generatedSourcePolicy, maxSourceBytes,
    structuralRules, duplicationSettings, debtModel, recordIgnoreRules(ignore), parsers,
    registeredPlugins(plugins).map(plugin => [pluginIdentity(plugin), pluginRegistration(plugin)]),
  ];
  return digest(canonicalJson(identity));
}

export function inspectionKey(profile: string, imports?: string): string {
  return imports === undefined ? profile : digest(JSON.stringify([profile, imports]));
}

interface ImportRequest extends CoverageInputs {
  readonly findingInputs: readonly FindingInput[];
  readonly licenseInputs?: readonly LicenseInput[];
  readonly findingRoot?: string;
}

/** Give inspection the same input bytes that were fingerprinted, even if a report file is replaced during analysis. */
export async function inspectionImports(root: string, request: ImportRequest) {
  const { findingInputs, licenseInputs = [], findingRoot = root } = request;
  if (!hasCoverageInputs(request) && !findingInputs.length && !licenseInputs.length) return undefined;
  const bytes = new Map<string, Promise<Buffer>>();
  const readImportBytes = (file: string): Promise<Buffer> => {
    const known = bytes.get(file);
    if (known !== undefined) return known;
    const pending = readTextImport(file);
    bytes.set(file, pending);
    return pending;
  };
  const coverageFiles = (input: string | readonly string[] | undefined) => input === undefined
    ? undefined : Promise.all((typeof input === 'string' ? [input] : input).map(async file => [file, digest(await readImportBytes(file))]));
  const [lcov, goCover, cobertura, jacoco, findings, licenseEvidence] = await Promise.all([
    coverageFiles(request.lcov), coverageFiles(request.goCover), coverageFiles(request.cobertura), coverageFiles(request.jacoco),
    Promise.all(findingInputs.map(async ({ file, ...input }) => [input, digest(await readImportBytes(file))])),
    licenseInputs.length ? readLicenseImports(licenseInputs, root) : undefined,
  ]);
  const license = licenseEvidence && { ...licenseEvidence,
    files: licenseEvidence.files.map(({ bytes, ...file }) => [file, digest(bytes)]) };
  const imports = digest(canonicalJson({ root, findingRoot, lcov, goCover, cobertura, jacoco, findings, license }));
  return { imports, readImportBytes, licenseEvidence };
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => isRecord(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
}
