import { pluginScope } from './plugin-scope.js';
import type { Outcome } from '../../engine/execute.js';
import type { Plugin } from '../../engine/plugin.js';
import type { CodeStructure } from '../../model/code-structure.js';
import { debtModel } from '../../model/quality-summary.js';
import { digest, sourceDirectoriesExcluded } from '../../model/snapshot.js';
import type { SourceSnapshot } from '../../model/source.js';
import { defaultSourceExclusions, generatedSourcePolicy } from '../../profile/exclusions.js';
import { duplicationSettings, structuralRules } from '../../profile/maintainability.js';
import type { AnalysisInput } from '../inspect.js';
import { analysisProfile } from './analysis-report.js';
import type { AnalysisSources } from './phases.js';
import type { LanguageProvider } from './languages.js';

interface FileResult {
  readonly blob: string;
  syntax?: CodeStructure;
  outcomes?: ReadonlyMap<string, Outcome>;
}

export class HistoryFiles {
  readonly current = new Map<string, FileResult>();

  constructor(private readonly ids: ReadonlyMap<string, string>, private readonly previous?: ReadonlyMap<string, FileResult>) {}

  read(path: string): FileResult | undefined {
    const result = this.previous?.get(path);
    return result?.blob === this.ids.get(path) ? result : undefined;
  }

  retain(path: string, result: Omit<FileResult, 'blob'>): void {
    const blob = this.ids.get(path);
    if (blob !== undefined) this.current.set(path, { ...this.current.get(path), ...result, blob });
  }
}

/** Reuses file results between adjacent inspections. */
export class AnalysisHistory {
  private previous?: { readonly profile: string; readonly files: HistoryFiles };

  constructor(private readonly configuration?: unknown) {}

  begin(snapshot: SourceSnapshot, profile: string): HistoryFiles | undefined {
    if (snapshot.subject.kind !== 'commit' || snapshot.blobIds === undefined) return undefined;
    const key = digest(JSON.stringify([this.configuration, profile]));
    const files = new HistoryFiles(snapshot.blobIds, this.previous?.profile === key ? this.previous.files.current : undefined);
    this.previous = { profile: key, files };
    return files;
  }
}

export function historyProfile(input: AnalysisInput, sources: AnalysisSources, operationConfiguration?: string): string {
  return JSON.stringify([process.version, analysisProfile, input.excludedPaths, input.excludedOutput,
    sourceDirectoriesExcluded, defaultSourceExclusions, generatedSourcePolicy, structuralRules, duplicationSettings, debtModel,
    operationConfiguration, sources.plugins.map(pluginIdentity),
    sources.languages.plugins.filter(plugin => plugin.unavailableReason !== undefined).map(pluginIdentity),
    sources.languages.providers.map(({ plugin }) => sources.languages.describe(plugin).providesLanguages?.map(({ id }) => id))]);
}

export function pluginIdentity(plugin: Plugin) {
  const { operations, ...manifest } = plugin;
  return { ...manifest, ...pluginScope(plugin), operations: operations.map(({ execute, inputs, output, ...operation }) => ({ ...operation,
    inputs: Object.entries(inputs).map(([port, contract]) => [port, contract.id]), output: output.id,
    implementation: operation.implementation ?? execute.toString(),
  })) };
}

/**
 * Whether a file's outcomes hold for the same blob in a later commit: each completed without diagnostics, failed because its
 * parser rejected the bytes, or was blocked. An operation is blocked only by another of the same plan that did not complete,
 * so with every failure among them a rejected input, the blocked ones repeat as well.
 */
export function reusableOutcomes(outcomes: ReadonlyMap<string, Outcome>): boolean {
  return [...outcomes.values()].every(outcome => outcome.state === 'completed' ? !outcome.diagnostics?.length
    : outcome.state === 'blocked' || outcome.kind === 'invalid-input');
}

export function canReuseBatch(provider: LanguageProvider): boolean {
  return provider.operation.fileIndependent === true
    && !provider.plugin.operations.some(operation => operation.scope === 'repository' && operation.role === 'inspection')
    && provider.plugin.produces.some(product => product.contract === provider.operation.output.id && product.persistence === 'transient');
}
