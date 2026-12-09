import assert from 'node:assert/strict';
import type { AssertPredicate } from 'node:assert';
import { hash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { createRepometry } from '../../../main/ts/runtime.js';
import { codeStructure } from '@repometry/core';
import type { Candidate, CodeStructure, PluginManifest, StructuralCheck } from '@repometry/core';
import { recoveredSyntax } from '@repometry/core/internal/model/code-structure.js';
import type { RecoveryDetails } from '@repometry/core/internal/model/code-structure.js';
import { languageJs } from './analysis.js';

/** The CLI with the JavaScript and TypeScript plugins that distributions bundle. */
const { inspect } = createRepometry(languageJs);

export type Facts = CodeStructure & { readonly [recoveredSyntax]?: RecoveryDetails };
export type Parse = (source: string | Uint8Array, path?: string) => Promise<Facts>;
type Report = Awaited<ReturnType<typeof inspect>>;

/** Joins source lines and ends the file with a line break. */
export const lines = (...source: readonly string[]) => [...source, ''].join('\n');

/** Parses one file with the plugin's first operation, which must read the file port and return valid facts. */
export function parser(plugin: Pick<PluginManifest, 'create'>, defaultPath: string): Parse {
  return async (source, path = defaultPath) => {
    const [operation] = (await plugin.create(undefined, { root: '.' })).operations;
    assert.ok(operation);
    const bytes = typeof source === 'string' ? Buffer.from(source) : source;
    const facts = await operation.execute({
      read: <T>(port: string) => {
        assert.equal(port, 'file');
        return { path, bytes } as T;
      },
      emitDiagnostic: assert.fail,
    });
    assert.ok(codeStructure.accepts(facts));
    return facts;
  };
}

const checks = new Set<string>(['function-parameters', 'return-statements', 'boolean-logic', 'nested-control-flow',
  'function-complexity', 'file-complexity'] satisfies StructuralCheck[]);
type Field = Exclude<keyof CodeStructure, typeof recoveredSyntax> | StructuralCheck | 'recovery';

export const recovery = (facts: Facts) => facts[recoveredSyntax];

/**
 * Expected facts keyed by a structure field, `recovery` or an observation check. A key may name the
 * properties to compare after a colon, taken from the value or from each row of a list:
 * `'cognitiveFunctions:value': [1, 2]`, `'boolean-logic:line,value': [[3, 1]]` or `'clones:scheme': 'c-tokens/v1'`.
 * Observation checks compare `anchor,line,endLine,value` unless the key names other properties or `*` for whole rows;
 * other fields compare their whole value. An `undefined` value asserts that the field is absent.
 */
export type Expect = { readonly [key in Field | `${Field}:${string}`]?: unknown };

export function expectFacts(facts: Facts, expected: Expect) {
  for (const [key, value] of Object.entries(expected)) {
    const [field = key, properties = checks.has(field) ? 'anchor,line,endLine,value' : '*'] = key.split(':');
    const actual: unknown = field === 'recovery' ? recovery(facts)
      : checks.has(field) ? facts.observations?.filter(row => row.check === field)
      : facts[field as keyof CodeStructure];
    const names = properties.split(',');
    const pick = (row: object) => names.length === 1 ? Reflect.get(row, names[0]!) : names.map(name => Reflect.get(row, name));
    const projected = properties === '*' || actual === undefined ? actual
      : Array.isArray(actual) ? actual.map(pick) : pick(actual as object);
    assert.deepEqual(projected, value, key);
  }
}

export interface Case {
  readonly name: string;
  readonly source: string | Uint8Array;
  readonly path?: string;
  readonly expect?: Expect;
  /** The parse must fail with this error description instead of returning facts. */
  readonly rejects?: AssertPredicate;
  /** Checks that do not fit the table. */
  readonly then?: (facts: Facts) => unknown;
}

/** Registers one test per case, named after the language and the case. */
export function cases(language: string, parse: Parse, list: readonly Case[]) {
  for (const { name, source, path, expect = {}, rejects, then } of list) {
    test(language + ' ' + name, async () => {
      if (rejects) return assert.rejects(parse(source, path), rejects);
      const facts = await parse(source, path);
      expectFacts(facts, expect);
      await then?.(facts);
    });
  }
}

type Flow = readonly [construct: string, body: readonly string[], cyclomatic: number, cognitive: number, depth: number];

/** Cases for a function at line 1, column 1 whose indented body holds one control-flow construct. */
export const flowCases = (name: string, wrap: (body: string[]) => string, flows: readonly Flow[]) =>
  flows.map(([construct, body, cyclomatic, cognitive, depth]): Case => ({
    name: 'measures ' + construct, source: wrap(body.map(line => '  ' + line)),
    expect: {
      cyclomaticFunctions: [{ name, line: 1, column: 1, value: cyclomatic }],
      cognitiveFunctions: [{ name, line: 1, column: 1, value: cognitive }],
      cognitiveComplexity: cognitive, 'nested-control-flow:anchor,value': depth ? [[name, depth]] : [],
    },
  }));

export function grammarAsset(language: string, name = 'tree-sitter.wasm'): URL {
  return new URL('../resources/' + name, import.meta.resolve('@repometry/language-' + language));
}

/** Checks the plugin identity, its tools, its language selectors and the digest of the bundled grammar. */
export async function expectManifest(plugin: PluginManifest, expected: {
  readonly id: string; readonly tools: Readonly<Record<string, string>>;
  readonly languages: readonly (readonly [string, readonly string[]])[];
  readonly asset?: string | URL; readonly sha256?: string;
}) {
  assert.equal(plugin.id, expected.id);
  assert.deepEqual(plugin.tools, expected.tools);
  assert.deepEqual(plugin.languages?.map(({ id, include }) => [id, include]), expected.languages);
  if (expected.asset) assert.equal(hash('sha256', await readFile(expected.asset)), expected.sha256);
}

/**
 * Parses each source, optionally given with its path, picks one clone candidate from it and compares its hashes
 * with the original's: `true` expects the same hash, `false` a different one. Returns the picked candidates.
 */
export async function compareClones<Name extends string>(parse: Parse, scheme: string,
  pick: (candidates: readonly Candidate[], facts: Facts) => Candidate | undefined,
  sources: Readonly<Record<'original' | Name, string | readonly [source: string, path: string]>>,
  same: { readonly [hash in 'exact' | 'similar']?: { readonly [name in Name]?: boolean } }) {
  const found = {} as Record<'original' | Name, Candidate>;
  for (const [name, entry] of Object.entries(sources) as ['original' | Name, string | readonly [string, string]][]) {
    const facts = await (typeof entry === 'string' ? parse(entry) : parse(...entry));
    assert.equal(facts.clones?.scheme, scheme, name);
    const candidate = pick(facts.clones.candidates, facts);
    assert.ok(candidate, name);
    found[name] = candidate;
  }
  for (const kind of ['exact', 'similar'] as const) {
    for (const [name, equal] of Object.entries(same[kind] ?? {})) {
      const [actual, expected, message] = [found[name as Name][kind], found.original[kind], name + ' ' + kind];
      if (equal) assert.equal(actual, expected, message);
      else assert.notEqual(actual, expected, message);
    }
  }
  return found;
}

/** The exact clone hash of space-separated tokens. */
export const tokenHash = (source: readonly string[]) => hash('sha256',
  source.flatMap(line => line.split(' ')).map(token => token.length + ':' + token).join(''), 'base64url');

export const spans = (candidates: readonly Candidate[]) =>
  candidates.map(({ start, end, line, endLine, nodes, codeLines }) => [start, end, line, endLine, nodes, codeLines]);

export async function writeFiles(directory: string, files: Readonly<Record<string, string | Uint8Array>>) {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(directory, path)), { recursive: true });
    await writeFile(join(directory, path), content);
  }
}

/** Writes files into a temporary directory that the test removes. */
export async function fixtureDirectory(t: TestContext, files: Readonly<Record<string, string | Uint8Array>>) {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-language-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFiles(directory, files);
  return directory;
}

export const inspectTree = (directory: string, plugins: Parameters<typeof inspect>[0]['plugins'], output = '.repometry') =>
  inspect({ directory, output: join(directory, output), source: { workingTree: true }, plugins });

export const providerOf = (report: Report, path: string) =>
  report.pluginData?.inventory?.find(file => file.path === path)?.provider;

/** File measurements by definition. A later row for the same definition replaces an earlier one. */
export const metricsOf = (report: Report, path: string) => Object.fromEntries(report.measurements
  .filter(row => row.path === path).map(row => [row.definition, row.value]));
