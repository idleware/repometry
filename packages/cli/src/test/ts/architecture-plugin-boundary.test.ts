import assert from 'node:assert/strict';
import { dirname, posix } from 'node:path';
import { test } from 'node:test';
import { parse } from '@babel/parser';
import { traverseFast } from '@babel/types';
import type { Node } from '@babel/types';
import { analysisPhases, diffCoveragePhases } from '@repometry/core/internal/usecases/analysis/phases.js';
import { structureMeasures } from '@repometry/core/internal/model/code-structure.js';
import { fileTypes } from '@repometry/report/internal/json/projections/file-types.js';
import { findingCategories } from '@repometry/core/internal/model/finding.js';
import { builtInPlugins } from '../../main/ts/compose/built-ins.js';
import { babelProvider, jsSecurity } from '@repometry/language-javascript/internal/bundled.js';
import actionsSecurity from '@repometry/actions-security';
import dockerfile from '@repometry/dockerfile';
import summarySchema from '@repometry/report/internal/schemas/repository-summary-v1.schema.json' with { type: 'json' };
import { compositionRoot, readSource, sourceFiles } from './helpers/architecture-packages.js';

// Core and compose name no plugin: ids come from the composition root, never from a list kept here. The JavaScript,
// GitHub Actions and Dockerfile plugins left the built-ins for packages and stay off limits too.
const pluginIds = new Set([...builtInPlugins, babelProvider, jsSecurity, actionsSecurity, dockerfile].map(({ id }) => id));
// Core's own words that happen to equal a plugin id. Each is allowed everywhere in core and compose, for its reason.
const vocabulary = new Map<string, string>([
  ...findingCategories.map(word => [word, 'a finding category'] as const),
  ...structureMeasures.map(word => [word, 'a structure measure a language provider declares'] as const),
  ...fileTypes.map(({ id }) => [id, 'a file type id'] as const),
  ...[analysisPhases(true), diffCoveragePhases].flatMap(phases => Object.values(phases).flatMap(({ offers }) => Object.keys(offers)))
    .map(word => [word, 'a host port name, which stored operation records contain'] as const),
].filter(([word]) => pluginIds.has(word)));
// A section of the stored repository summary, named by its schema, may name a field: an object key or a type member.
const fieldNames = new Set(propertyNames(summarySchema).filter(word => pluginIds.has(word)));
// The syntax data of the file types lists language keywords, such as Lua's local, that share a plugin's name.

function propertyNames(schema: unknown): string[] {
  if (typeof schema !== 'object' || schema === null) return [];
  const own = 'properties' in schema && typeof schema.properties === 'object' && schema.properties ? Object.keys(schema.properties) : [];
  return [...own, ...Object.values(schema).flatMap(propertyNames)];
}

/** The text of a `+` chain of string literals, so an id split in two is still one literal. */
function constantText(node: Node): string | undefined {
  if (node.type === 'StringLiteral') return node.value;
  if (node.type !== 'BinaryExpression' || node.operator !== '+' || node.left.type === 'PrivateName') return undefined;
  const [left, right] = [constantText(node.left), constantText(node.right)];
  return left === undefined || right === undefined ? undefined : left + right;
}

/** The node that names a field: an object or class key, a type member, or the literal of an indexed access type. */
function fieldKey(node: Node): Node | undefined {
  const member = node.type === 'ObjectProperty' || node.type === 'ObjectMethod' || node.type === 'ClassProperty' || node.type === 'TSPropertySignature';
  if (member && !node.computed) return node.key;
  return node.type === 'TSIndexedAccessType' && node.indexType.type === 'TSLiteralType' ? node.indexType.literal : undefined;
}

interface Violation { readonly file: string; readonly line: number; readonly what: string }

/**
 * The violations of the plugin boundary in one source file of `src/main/ts`, given by its path there and its text. Core,
 * compose and the entry points refer to no file in `plugins/` but through the composition root; core and compose name no
 * built-in plugin, and compose writes no contract id.
 */
function pluginBoundaryViolations(file: string, text: string): Violation[] {
  const inCompose = file.startsWith('compose/') && file !== compositionRoot;
  const namesChecked = inCompose || file.startsWith('core/');
  if (!namesChecked && file.includes('/')) return [];
  const found: Violation[] = [];
  const report = (node: Node, what: string) => found.push({ file, line: node.loc?.start.line ?? 0, what });
  // Any literal path counts: an import, a re-export, `import()`, `require`, `import x = require`, `new URL` or `import.meta.resolve`.
  const path = (node: Node, value: string) => {
    const target = value.startsWith('.') ? posix.normalize(posix.join(dirname(file), value)).replace(/\.js$/, '.ts') : '';
    const namedPlugin = value === '@repometry/inspections' || value.startsWith('@repometry/inspections/');
    if (namedPlugin) report(node, `refers to ${value}`);
    else if (/^plugins(\/|$)/.test(target)) report(node, `refers to ${target}`);
  };
  const keys = new Set<Node>();
  const literal = (node: Node, value: string) => {
    path(node, value);
    if (!namesChecked) return;
    const allowed = (name: string) => vocabulary.has(name) || (keys.has(node) && fieldNames.has(name))
      || (name === 'maintainability' && file === 'core/model/inspection-category.ts');
    const id = [...pluginIds].find(name => value.startsWith(`${name}/`) || (value === name && !allowed(name)));
    if (id) report(node, `names the built-in plugin ${id} in '${value}'`);
    else if (inCompose && /^repometry\.[a-z0-9-]+\/v\d+$/.test(value)) report(node, `writes the contract id '${value}'`);
  };
  traverseFast(parse(text, { sourceType: 'module', plugins: ['typescript', 'importAttributes'], createImportExpressions: true }), node => {
    const key = fieldKey(node);
    if (key) keys.add(key);
    if (key?.type === 'Identifier') literal(key, key.name);
    const value = node.type === 'TemplateLiteral' ? node.quasis[0]?.value.cooked : constantText(node);
    if (value !== undefined) literal(node, value);
  });
  return found;
}

const mustReport: readonly (readonly [file: string, snippet: string])[] = [
  ['compose/review.ts', "import { structure } from '@repometry/inspections/internal/structure/structure.js';"],
  ['core/model/report.ts', "const source = import.meta.resolve('@repometry/inspections/internal/source/forges.js');"],
  ['compose/review.ts', "import { structure } from '../plugins/structure/structure.js';"],
  ['core/engine/plan.ts', "import type { Plugin } from '../../plugins/built-in.js';"],
  ['compose/inspect.ts', "export { coverage } from '../plugins/coverage/coverage.js';"],
  ['core/model/report.ts', "export * from '../../plugins/security/secrets.js';"],
  ['compose/review.ts', "const plugin = await import('../plugins/duplication/duplication.js');"],
  ['core/usecases/review.ts', "const scanner = require('../../plugins/security/secrets.js');"],
  ['compose/sources.ts', "import forges = require('../plugins/source/forges.js');"],
  ['compose/inspect.ts', "import { builtInPlugins } from '../plugins/built-in.js';"],
  ['core/model/quality-summary.ts', "const plugin = 'maintainability';"],
  ['compose/analysis-files.ts', 'const plugin = `js-security`;'],
  ['core/model/report.ts', 'const skips = { secrets: 1 };'],
  ['core/model/report.ts', "const plugins = { maintainability: 'maintainability' };"],
  ['compose/languages.ts', "const skips = { 'diff-coverage': true };"],
  ['core/usecases/review.ts', "const ignored = 'lcov/import';"],
  ['compose/phases.ts', 'const key = `maintainability/${operation}`;'],
  ['compose/sources.ts', "const fallback = 'local';"],
  ['core/model/report.ts', "const plugin = 'maintain' + 'ability';"],
  ['compose/diff-coverage.ts', "const result = 'repometry.diff-coverage-result/v1';"],
  ['plugin.ts', "export { structure } from './plugins/structure/structure.js';"],
  ['index.ts', "import type { Plugin } from './plugins/built-in.js';"],
  ['compose/languages.ts', "const script = new URL('../plugins/language-js/syntax.js', import.meta.url);"],
  ['core/engine/execute.ts', "const module = import.meta.resolve('../../plugins/coverage/coverage.js');"],
  ['core/model/language.ts', "interface Seen { readonly 'babel-syntax': number }"],
];

const mustPass: readonly (readonly [file: string, snippet: string])[] = [
  ['core/model/report.ts', "// the maintainability plugin and lcov/import are named in comments only\n/* 'structure/size' */ const a = 1;"],
  ['core/model/quality-summary.ts', "const smell = (category: string) => category === 'duplication' || category === 'structure';"],
  ['compose/phases.ts', 'const offers = { sources: cloneSources, lcov: lcovInput };'],
  ['compose/languages.ts', "const type = { id: 'dockerfile', label: 'Dockerfile' };"],
  ['core/model/code-structure.ts', "const measures = { duplication: 'duplication' };"],
  ['core/model/quality-summary.ts', "type Section = QualitySummary['maintainability']; const summary = { maintainability: grade };"],
  ['compose/sources.ts', "const words = ['localhost', 'structured', 'github-actions', 'my-maintainability'];"],
  ['cli/main.ts', "import { structure } from '../plugins/structure/structure.js'; const id = 'maintainability';"],
  ['report/json/projections/inspection-context.ts', "export const legacySyntaxPlugin = 'babel-syntax';"],
  ['compose/built-ins.ts', "import { structure } from '@repometry/inspections/internal/structure/structure.js';"],
  ['core/model/coverage-input.ts', "export const lcovInput = { id: 'repometry.lcov-input/v1' };"],
  ['compose/analysis-files.ts', "import { plan } from '../core/engine/plan.js'; import { extname } from 'node:path';"],
  ['plugin.ts', "export { pluginApi } from './core/engine/plugin.js'; const name = 'maintainability';"],
  ['compose/phases.ts', 'const key = `${plugin.id}/${operation.id}`;'],
];

test('the plugin boundary checker reports each way of naming a plugin from core or compose', () => {
  for (const [file, snippet] of mustReport) {
    assert.equal(pluginBoundaryViolations(file, snippet).length, 1, `${file}: ${snippet}`);
  }
});

test('the plugin boundary checker passes comments, core vocabulary, longer words and files outside core and compose', () => {
  for (const [file, snippet] of mustPass) assert.deepEqual(pluginBoundaryViolations(file, snippet), [], `${file}: ${snippet}`);
  assert.ok(vocabulary.size > 0 && [...vocabulary.values()].every(Boolean));
});

test('core and compose name no built-in plugin and import no plugin module but the composition root', () => {
  const found = sourceFiles.flatMap(file => pluginBoundaryViolations(file, readSource(file)));
  assert.deepEqual(found.map(({ file, line, what }) => `${file}:${line}: ${what}`), []);
});
