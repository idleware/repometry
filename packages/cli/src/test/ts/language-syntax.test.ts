import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Ajv2020 } from 'ajv/dist/2020.js';
import metricsSchema from '@repometry/report/internal/schemas/file-metrics-v1.schema.json' with { type: 'json' };
import inspectionSchema from '@repometry/report/internal/schemas/viewer-inspection-v1.schema.json' with { type: 'json' };
import catalogSchema from '@repometry/report/internal/schemas/metric-catalog-v1.schema.json' with { type: 'json' };
import reportJsonSchema from '@repometry/report/internal/schemas/report-v2.schema.json' with { type: 'json' };
import { analyzeSnapshot } from './helpers/analysis.js';
import { parser } from './helpers/language.js';
import { languageRegistry } from '../../main/ts/compose/languages.js';
import { bundledLanguages, defaultCli, languagePlugins } from './helpers/wasm-plugin.js';
import go from '@repometry/language-go';
import python from '@repometry/language-python';
import { pluginApi } from '@repometry/core/internal/engine/plugin.js';
import type { Plugin } from '@repometry/core/internal/engine/plugin.js';
import { codeStructure } from '@repometry/core/internal/model/code-structure.js';
import { sourceFile } from '@repometry/core/internal/model/snapshot.js';
import type { LanguageSyntax } from '@repometry/core';
import { isLanguageSyntax } from '@repometry/core/internal/model/language.js';
import { reportSchema } from '@repometry/core/internal/model/report.js';
import { savedLanguageSyntax } from '@repometry/core/internal/model/saved-language-syntax.js';
import { readReport } from '@repometry/report/internal/json/validation/report.js';
import type { Report } from '@repometry/core/internal/model/report.js';
import { babelProvider } from '@repometry/language-javascript/internal/bundled.js';
import { inspectionAsset } from '@repometry/report/internal/json/projections/inspection-details.js';
import { LocalReportStore } from '@repometry/report/internal/json/store/local-store.js';

const jsSyntax = babelProvider.providesLanguages[0]!.syntax;
const [goSyntax, pythonSyntax] = [go.languages?.[0]?.syntax!, python.languages?.[0]?.syntax!];

const fixtureSyntax = { lineComments: [';'], blockComments: [['/*', '*/']], nestedBlockComments: true,
  strings: [{ quote: '~', end: '!', doubleEnd: true }], keywords: ['zap'] } satisfies LanguageSyntax;

function provider(id: string, extension: string, syntax?: LanguageSyntax): Plugin {
  return { id: 'test-' + id, api: pluginApi, version: '1.0.0', kinds: ['language'],
    providesLanguages: [{ id, label: id, extensions: [extension], ...(syntax === undefined ? {} : { syntax }) }],
    produces: [{ contract: codeStructure.id, persistence: 'transient' }],
    operations: [{ id: 'read', role: 'provider', inputs: { file: sourceFile }, output: codeStructure,
      execute: inputs => ({ path: inputs.read('file', sourceFile).path, lines: 1, functions: 0, cyclomaticFunctions: [] }) }],
  };
}

test('Go source coordinates treat CR, CRLF and LF as line breaks and keep Unicode separators on the same line', async () => {
  const parse = parser(go, 'unicode.go');
  const facts = await parse('package sample;\rfunc Outer() {\r\n  _ = `one\u2028two\u2029three`; _ = func() {};\n}\n');
  assert.equal(facts.lines, 4);
  assert.deepEqual(facts.cyclomaticFunctions?.map(({ name, line }) => [name, line]), [['Outer', 2], [undefined, 3]]);
  assert.ok(facts.observations?.some(row => row.check === 'function-parameters' && row.line === 2 && row.endLine === 4));
});

test('syntax accepts the built-ins and checks markers, word lists and the object shape', async () => {
  for (const id of ['javascript', 'typescript', 'go', 'python']) assert.ok(isLanguageSyntax(bundledLanguages.syntax(id)), id);
  assert.ok(isLanguageSyntax(fixtureSyntax));
  for (const syntax of [
    { lineComments: [''] }, { lineComments: ['a b'] }, { lineComments: ['abcdefghij'] },
    { blockComments: [['/*']] }, { strings: [{ quote: '"', escapes: true }] },
    { strings: [{ quote: 'a\n' }] }, { strings: [{ quote: '~', raw: 1 }] },
    { strings: [{ quote: '~', end: '' }] }, { strings: [{ quote: '~', end: '123456789' }] },
    { strings: [{ quote: '~', doubleEnd: 'yes' }] }, { strings: [{ quote: '~', dollarInterpolation: 1 }] },
    { nestedBlockComments: 1 },
    { keywords: ['@word'] }, { keywords: Array.from({ length: 513 }, () => 'word') },
    { regexAfter: ['not a word'] }, { stringPrefixes: ['1bad'] }, { unknown: [] },
  ]) assert.equal(isLanguageSyntax(syntax), false, JSON.stringify(syntax));

  const bad = provider('fixture', '.fixture', { lineComments: [''] });
  await assert.rejects(() => analyzeSnapshot({ snapshot: { subject: { kind: 'commit', id: 'a'.repeat(40) }, files: [] },
    excludedOutput: null }, [bad]), /Invalid provided languages for plugin test-fixture/);
});

test('rendering old reports attaches built-in syntax and falls back by language ID without probing tools', () => {
  const report: Report = { schema: reportSchema, subject: { kind: 'commit', id: 'a'.repeat(40) },
    generatedAt: '2026-11-26T00:00:00.000Z', status: 'complete', scope: { files: 4, parsed: 4 }, appliedConfig: {},
    definitions: {}, diagnostics: [], measurements: [],
    pluginData: { metrics: [], measured: [], rules: [], products: {}, inventory: [
      { path: 'one.js', language: 'javascript' }, { path: 'two.ts', language: 'typescript' },
      { path: 'three.go', language: 'go' }, { path: 'four.py', language: 'python' },
    ].map(file => ({ ...file, lines: 1, analysed: true })) },
  };
  const expected = new Map([['javascript', jsSyntax], ['typescript', jsSyntax],
    ['go', goSyntax], ['python', pythonSyntax]]);
  const lookup = languageRegistry([...languagePlugins, provider('fixture', '.fixture')]);
  for (const languages of [bundledLanguages, lookup]) {
    const entries = inspectionAsset(report, { languages }).inspection.metrics.languages!;
    assert.equal(entries.length, expected.size);
    assert.deepEqual(new Map(entries.map(({ id, syntax }) => [id, syntax])), expected);
    assert.ok(languages.catalog.every(entry => !Object.hasOwn(entry, 'syntax')));
  }
});

test('display syntax reaches view assets without recording a parser or syntax in saved data', async () => {
  const displayOnly = ['main.c', 'main.cpp', 'settings.json', 'settings.toml', 'site.css', 'Dockerfile'];
  const report = await analyzeSnapshot({
    snapshot: { subject: { kind: 'commit', id: 'c'.repeat(40) },
      files: [...displayOnly, 'plain.rb'].map(path => ({ path, bytes: Buffer.from('\n') })) },
    excludedOutput: null,
  });
  const metrics = inspectionAsset(report, { languages: bundledLanguages }).inspection.metrics;
  for (const id of ['c', 'cpp', 'css', 'dockerfile', 'ruby']) {
    assert.ok(isLanguageSyntax(metrics.languages?.find(entry => entry.id === id)?.syntax), id);
  }
  assert.ok(metrics.files.filter(file => displayOnly.includes(file.path)).every(file => file.provider === undefined));
  // The viewer's own scanners colour JSON and TOML.
  for (const id of ['json', 'toml']) assert.equal(metrics.languages?.find(entry => entry.id === id)?.syntax, undefined, id);
  assert.ok(report.pluginData?.languages?.every(language => !Object.hasOwn(language, 'syntax')));
});

test('the display falls back to the catalogue for languages without declared syntax', () => {
  assert.ok(bundledLanguages.syntax('c'));
  assert.equal(languageRegistry([provider('c', '.c', fixtureSyntax)]).syntax('c'), fixtureSyntax);
  assert.equal(languageRegistry([provider('c', '.c')]).syntax('c'), bundledLanguages.syntax('c'));
  assert.equal(languageRegistry([provider('fixture', '.fixture')]).syntax('fixture'), undefined);
});

test('a saved report preserves custom syntax for its viewer without the plugin installed', async t => {
  const root = await mkdtemp(join(tmpdir(), 'repometry-language-syntax-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const fixture = provider('fixture', '.fixture', fixtureSyntax);
  const unused = provider('unused', '.unused', fixtureSyntax);
  const report = await analyzeSnapshot({
    snapshot: { subject: { kind: 'commit', id: 'b'.repeat(40) }, files: ['first.fixture', 'second.fixture'].map(path => ({ path, bytes: Buffer.from('zap ~a~ ; note\n') })) },
    excludedOutput: null,
  }, [fixture, unused]);
  const rows = report.pluginData?.products[savedLanguageSyntax];
  assert.deepEqual(rows?.map(({ value }) => value), [{ fixture: fixtureSyntax }]);
  assert.throws(() => readReport({ ...report, pluginData: { ...report.pluginData,
    products: { ...report.pluginData?.products, [savedLanguageSyntax]: [{ ...rows?.[0], value: { fixture: { keywords: ['bad word'] } } }] },
  } }), /invalid language syntax/);
  const plugins = report.appliedConfig.plugins;
  assert.ok(Array.isArray(plugins));
  const declared = plugins.find(plugin => plugin.id === 'test-fixture')?.providesLanguages;
  assert.deepEqual(declared, [{ id: 'fixture', label: 'fixture', extensions: ['.fixture'] }]);
  assert.ok(report.pluginData?.languages?.every(language => !Object.hasOwn(language, 'syntax')));

  const store = new LocalReportStore(root);
  await store.save(report);
  const original = await store.read(report.subject);
  const asset = inspectionAsset(original);
  assert.equal(asset.inspection.metrics.languages?.length, 1);
  const newer = languageRegistry([provider('fixture', '.fixture', { keywords: ['another'] })]);
  assert.deepEqual(inspectionAsset(original, { languages: newer }).inspection.metrics.languages, asset.inspection.metrics.languages);
  assert.deepEqual(asset.inspection.metrics.languages?.find(entry => entry.id === 'fixture')?.syntax, fixtureSyntax);
  const validator = new Ajv2020({ schemas: [catalogSchema, reportJsonSchema, metricsSchema] });
  const metrics = validator.getSchema(metricsSchema.$id)!;
  const inspection = validator.compile(inspectionSchema);
  const data = JSON.parse(JSON.stringify(asset));
  assert.ok(metrics(data.inspection.metrics), JSON.stringify(metrics.errors));
  assert.ok(inspection(data), JSON.stringify(inspection.errors));

  const show = spawnSync(process.execPath, [defaultCli, 'show', report.subject.id, '--files', '--store', root], { cwd: root, encoding: 'utf8' });
  assert.equal(show.status, 0, show.stderr);
  const shown = JSON.parse(show.stdout).languages;
  assert.ok(shown.some((entry: { id: string }) => entry.id === 'fixture'));
  assert.ok(shown.every((entry: object) => !Object.hasOwn(entry, 'syntax')));
});
