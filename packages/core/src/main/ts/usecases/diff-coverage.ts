import { execute } from '../engine/execute.js';
import { plan } from '../engine/plan.js';
import type { Plugin, Product } from '../engine/plugin.js';
import { changesInput } from '../model/changes.js';
import type { GitChanges } from '../model/changes.js';
import { lcovInput } from '../model/coverage-input.js';
import { diffCoverageResult } from '../model/diff-coverage.js';
import type { DiffCoverage, DiffCoverageResult } from '../model/diff-coverage.js';
import type { SourceSnapshot } from '../model/source.js';
import { sourceLineCounts } from '../model/snapshot.js';
import { normalizeExclusions, sourceExclusionMatcher } from '../profile/exclusions.js';
import { claimMatcher } from './analysis/file-selection.js';
import type { AnalysisLanguages } from './analysis/languages.js';
import { candidatesOf, diffCoveragePhases, phaseInputs, selectOperations } from './analysis/phases.js';
import { pluginScope, scopedMatcher } from './analysis/plugin-scope.js';
import { assessDiffCoverage } from './diff-coverage-policy.js';
import type { CoverageDecision } from './diff-coverage-policy.js';

export const diffCoverageSchema = 'urn:repometry:schema:diff-coverage:1';

export interface DiffCoverageReport extends DiffCoverage {
  readonly schema: typeof diffCoverageSchema;
  readonly requestedBase: string;
  readonly base: string;
  readonly head: string;
  readonly generatedAt: string;
  readonly appliedConfig: Readonly<Record<string, unknown>>;
  readonly decision: CoverageDecision | null;
}

export interface DiffCoverageSource {
  readonly requestedBase: string;
  readonly base: string;
  readonly head: string;
  readonly snapshot: SourceSnapshot;
  readonly changes: GitChanges;
  readonly root: string;
  readonly lcovText: string;
  readonly appliedConfig: Readonly<Record<string, unknown>>;
}

export interface DiffCoveragePorts {
  readInputs(excludedPaths: readonly string[], excludes: (path: string) => boolean): Promise<DiffCoverageSource>;
  measure(source: DiffCoverageSource, excludes: (path: string) => boolean): Promise<DiffCoverageResult>;
}

interface DiffCoverageOptions {
  readonly exclude?: readonly string[];
  readonly minimumPercent?: number;
}

interface DiffCoveragePlugins {
  readonly defaults: readonly Plugin[];
  readonly languages: AnalysisLanguages;
  readonly registered: (plugins: readonly Plugin[]) => readonly Plugin[];
}

/** Prepares the default plan once and selects a new plan only for scoped built-in plugins. */
export function prepareDiffCoverage({ defaults, languages, registered }: DiffCoveragePlugins) {
  const operations = (plugins: readonly Plugin[]) => selectOperations(plugins, diffCoveragePhases,
    new Set(languages.providers.map(({ key }) => key)), languages.diffCoveragePlugins).changedLines;
  const changedLines = operations(defaults);
  const { plugin: measurer, key } = changedLines.find(({ operation }) => operation.output === diffCoverageResult)!;
  // The result records the version of the import-kind plugin that reads the coverage input.
  const { plugin: importer } = changedLines.find(({ plugin, operation }) => plugin.kinds.includes('import')
    && Object.values(operation.inputs).includes(lcovInput))!;
  const defaultPlan = diffPlan(changedLines);

  function diffPlan(selected: typeof changedLines) {
    const scope = new Map(selected.map(({ plugin }) => [plugin.id, scopedMatcher(plugin, claimMatcher(plugin.claims, languages.fileTypeId))]));
    return plan({ plugins: candidatesOf(selected, scope), select: [key], inputs: phaseInputs(diffCoveragePhases.changedLines) });
  }

  function coveragePlan(plugins: readonly Plugin[]) {
    const builtIns = languages.diffCoveragePlugins;
    if (!plugins.some(plugin => builtIns.has(plugin.id) && pluginScope(plugin))) return defaultPlan;
    return diffPlan(operations(registered(plugins).filter(plugin => builtIns.has(plugin.id))));
  }

  async function measure({ changes, lcovText, root, snapshot }: DiffCoverageSource, excludes: (path: string) => boolean,
    plugins: readonly Plugin[] = []): Promise<DiffCoverageResult> {
    const inputs = new Map<string, Product>([
      ['changes', { contract: changesInput.id, value: changes }],
      ['lcov', { contract: lcovInput.id, value: { text: lcovText, root, sourceLines: sourceLineCounts(snapshot.files), excludes } }],
    ]);
    const result = (await execute(coveragePlan(plugins), inputs)).get(key);
    if (!result || result.state !== 'completed') throw new Error(result?.reason ?? 'Diff coverage did not run');
    return result.product.value as DiffCoverageResult; // execute() checked it against the contract
  }

  return { importer, measurer, measure };
}

export async function executeDiffCoverage(options: DiffCoverageOptions, ports: DiffCoveragePorts) {
  const excludedPaths = normalizeExclusions(options.exclude ?? []);
  const source = await ports.readInputs(excludedPaths, sourceExclusionMatcher(excludedPaths));
  const value = await ports.measure(source, sourceExclusionMatcher(excludedPaths, source.snapshot.generatedExcluded));
  const { uncovered, ...observation } = value;
  const { requestedBase, base, head, appliedConfig } = source;
  const report: DiffCoverageReport = {
    schema: diffCoverageSchema, requestedBase, base, head, generatedAt: new Date().toISOString(), appliedConfig,
    ...observation, decision: options.minimumPercent === undefined ? null : assessDiffCoverage(value, options.minimumPercent),
  };
  return { report, uncovered };
}
