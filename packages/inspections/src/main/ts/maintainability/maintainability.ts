import { codeStructure, findingResult } from '@repometry/core/internal/engine/author-contracts.js';
import type { FindingResult } from '@repometry/core/internal/engine/author-contracts.js';
import { bundledPlugin, pluginManifestSchema } from '@repometry/core/internal/engine/plugin-manifest.js';
import type { Plugin } from '@repometry/core/internal/engine/plugin.js';
import { structureCodeLines } from '@repometry/core/internal/model/code-structure.js';
import type { JsonValue } from '@repometry/core/internal/model/plugin-data.js';
import type { Measurement } from '@repometry/core/internal/model/measurement.js';
import { definitions } from '@repometry/core/internal/model/measurement.js';
import { sourceFile } from '@repometry/core/internal/model/snapshot.js';
import { configuredRules } from '@repometry/core/internal/profile/maintainability.js';
import { structuralSmells } from './structural-smells.js';

export function maintainability(options?: JsonValue): Plugin {
  const rules = configuredRules(options);
  const plugin = bundledPlugin({
    schema: pluginManifestSchema, id: 'maintainability', version: '1.0.0', category: 'maintainability',
    checks: Object.entries(rules).map(([id, { limit, minutesPerExcess }]) =>
      ({ id, defaults: { limit, cost: minutesPerExcess } })),
    create: () => ({
      produces: [{ contract: findingResult.id, persistence: 'report', metrics: [
        { id: definitions.cognitiveComplexity, label: 'Cognitive complexity', unit: 'count', scope: 'file', aggregate: 'sum',
          better: 'lower', group: 'Maintainability' },
        { id: definitions.classes, label: 'Classes', unit: 'count', scope: 'file', aggregate: 'sum', better: 'none', group: 'Size' },
        { id: definitions.codeLines, label: 'Lines of code', short: 'Code lines', unit: 'count', scope: 'file', aggregate: 'sum', better: 'none',
          group: 'Size' },
        { id: definitions.comments, label: 'Comment lines', unit: 'count', scope: 'file', aggregate: 'sum', better: 'none', group: 'Size' },
      ] }],
      operations: [{
        id: 'file', role: 'inspection', inputs: { syntax: codeStructure, source: sourceFile }, output: findingResult,
        execute(inputs): FindingResult {
          const facts = inputs.read('syntax', codeStructure);
          const { path, observations = [], cognitiveFunctions = [], cognitiveComplexity, classes, commentLines } = facts;
          const codeLines = structureCodeLines(facts);
          const counts = [[definitions.cognitiveComplexity, cognitiveComplexity], [definitions.classes, classes],
            [definitions.codeLines, codeLines?.length], [definitions.comments, commentLines]] as const;
          return {
            findings: structuralSmells(path, observations, rules),
            measurements: [
              ...cognitiveFunctions.map(({ line, column, name, value }) =>
                Object.freeze({ definition: definitions.cognitiveComplexity, target: 'function' as const, path, line, column, name, value })),
              ...counts.flatMap<Measurement>(([definition, value]) => value === undefined ? [] : [Object.freeze({ definition, target: 'file', path, value })]),
            ],
          };
        },
      }],
    }),
  }, { tool: 'repometry', category: 'structure' });
  return options === undefined ? plugin : { ...plugin, settings: options, limits: { structuralRules: rules } };
}
