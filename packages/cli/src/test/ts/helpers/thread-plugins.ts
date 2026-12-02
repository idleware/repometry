import { setTimeout as sleep } from 'node:timers/promises';
import { pluginApi } from '@repometry/core/internal/engine/plugin.js';
import type { Plugin } from '@repometry/core/internal/engine/plugin.js';
import { codeStructure, recoveredSyntax } from '@repometry/core/internal/model/code-structure.js';
import { measurements } from '@repometry/core/internal/model/measurement.js';
import { sourceFile, utf8 } from '@repometry/core/internal/model/snapshot.js';
import { languageRegistry } from '../../../main/ts/compose/languages.js';
import { withLanguageJs } from './analysis.js';

/**
 * A parser for `.fx` fixtures, built the same way on the test's thread and in each file thread. A file's first character
 * picks the outcome: `!` a syntax error, `#` a crash, `?` a recovered parse; the digits after it a delay in milliseconds,
 * which lets later files finish first. `parses` counts the parses of each path on this thread.
 */
export function threadPlugins(parses = new Map<string, number>()): readonly Plugin[] {
  const parser: Plugin = { id: 'test-fx', version: '1', api: pluginApi, kinds: ['language'], languageProvenanceRequiresSource: true,
    claims: { extensions: ['.fx'] }, produces: [{ contract: codeStructure.id, persistence: 'transient' }],
    operations: [{ id: 'parse', role: 'provider', inputs: { source: sourceFile }, output: codeStructure, async execute(inputs) {
      const { path, bytes } = inputs.read('source', sourceFile);
      parses.set(path, (parses.get(path) ?? 0) + 1);
      const text = utf8(bytes);
      await sleep(Number(/\d+/.exec(text)?.[0] ?? 0));
      if (text.startsWith('!')) throw new SyntaxError(`Unexpected token in ${path} at line 1, column 1`);
      if (text.startsWith('#')) throw new Error(`Parser crashed on ${path}`);
      const lines = text.split('\n').length;
      return text.startsWith('?')
        ? { path, lines, [recoveredSyntax]: { reason: 'Unexpected token', location: 'line 1, column 1', omitted: 1 } }
        : { path, lines, functions: lines % 3 };
    } }],
  };
  const reader: Plugin = { id: 'test-fx-reader', version: '1', api: pluginApi, kinds: ['analysis'],
    claims: { extensions: ['.fx'] }, produces: [{ contract: measurements.id, persistence: 'report' }],
    operations: [{ id: 'read', role: 'inspection', inputs: { syntax: codeStructure }, output: measurements, execute(inputs) {
      inputs.read('syntax', codeStructure);
      return [];
    } }],
  };
  return [parser, reader];
}

export function threadLanguages(parses?: Map<string, number>) {
  return languageRegistry(withLanguageJs(threadPlugins(parses)));
}
