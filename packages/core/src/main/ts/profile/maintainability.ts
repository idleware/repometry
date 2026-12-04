import type { CheckLimits, DuplicationSettings, InspectionInputs, Plugin, StructuralRules } from '../engine/plugin.js';
import { codeStructure, codeStructures } from '../model/code-structure.js';
import { isRecord } from '../model/plugin-data.js';
import type { JsonValue } from '../model/plugin-data.js';
import { digest } from '../model/snapshot.js';

export const structuralRules = {
  'function-parameters': { limit: 5, minutesPerExcess: 10 },
  'return-statements': { limit: 6, minutesPerExcess: 10 },
  'boolean-logic': { limit: 4, minutesPerExcess: 10 },
  'nested-control-flow': { limit: 4, minutesPerExcess: 20 },
  'function-complexity': { limit: 15, minutesPerExcess: 10 },
  'file-complexity': { limit: 50, minutesPerExcess: 5 },
} as const satisfies StructuralRules;

export const duplicationSettings = { minCodeLines: 12, minNodes: 50, minutesPerRepeatedLine: 2 } as const satisfies DuplicationSettings;

const whole = (minimum: number) => ({ type: 'integer', minimum, maximum: Number.MAX_SAFE_INTEGER });

/** Options of the `maintainability` plugin: the limit of each check, and the minutes each unit over it costs. */
export const structuralOptionsSchema = {
  type: 'object', additionalProperties: false,
  properties: Object.fromEntries(Object.keys(structuralRules).map(check => [check,
    { type: 'object', additionalProperties: false, properties: { limit: whole(0), cost: whole(0) } }])),
};

/** Options of the `duplication` plugin: the smallest repeated code to report, and the minutes each repeated line costs. */
export const duplicationOptionsSchema = {
  type: 'object', additionalProperties: false,
  properties: { minLines: whole(1), minTokens: whole(1), cost: whole(0) },
};

/** The default rules with what the validated options replace. */
export function configuredRules(options?: JsonValue): StructuralRules {
  if (!isRecord(options)) return structuralRules;
  return Object.fromEntries(Object.entries(structuralRules).map(([check, rule]) => {
    const { limit = rule.limit, cost = rule.minutesPerExcess } = (options[check] ?? {}) as { limit?: number; cost?: number };
    return [check, { limit, minutesPerExcess: cost }];
  })) as unknown as StructuralRules;
}

export function configuredDuplication(options?: JsonValue): DuplicationSettings {
  if (!isRecord(options)) return duplicationSettings;
  const { minLines = duplicationSettings.minCodeLines, minTokens = duplicationSettings.minNodes,
    cost = duplicationSettings.minutesPerRepeatedLine } = options as { minLines?: number; minTokens?: number; cost?: number };
  return { minCodeLines: minLines, minNodes: minTokens, minutesPerRepeatedLine: cost };
}

/** The rules and duplication settings that apply to a run of these plugins. */
export function appliedMaintainability(plugins: readonly Plugin[]) {
  const limits = plugins.flatMap(plugin => plugin.limits ?? []);
  return Object.assign({ structuralRules, duplication: duplicationSettings }, ...limits) as Required<CheckLimits>;
}

/** Parsers collect the repeated code themselves, so they receive the configured minimum. */
export function withDuplicationSettings(plugins: readonly Plugin[]): readonly Plugin[] {
  const duplication = plugins.find(({ limits }) => limits?.duplication)?.limits?.duplication;
  if (!duplication) return plugins;
  return plugins.map(plugin => !plugin.kinds.includes('language') ? plugin : { ...plugin,
    ...(isRecord(plugin.settings) && isRecord(plugin.settings.duplication)
      ? { settings: { ...plugin.settings, duplication: { ...duplication, minTokens: duplication.minNodes } } as JsonValue } : {}),
    operations: plugin.operations.map(operation => operation.output.id !== codeStructure.id && operation.output.id !== codeStructures.id
      ? operation : { ...operation,
        implementation: digest(JSON.stringify([operation.implementation ?? operation.execute.toString(), duplication])),
        execute: (inputs: InspectionInputs) => operation.execute({ ...inputs, duplication }) }) });
}
