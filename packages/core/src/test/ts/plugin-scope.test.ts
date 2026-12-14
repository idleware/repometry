import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DataContract, Operation, Plugin } from '../../main/ts/engine/plugin.js';
import { changesInput } from '../../main/ts/model/changes.js';
import type { GitChanges } from '../../main/ts/model/changes.js';
import { lcovInput } from '../../main/ts/model/coverage-input.js';
import type { CoverageInput } from '../../main/ts/model/coverage-input.js';
import { sourceFiles } from '../../main/ts/model/snapshot.js';
import { pathScope, pluginScope, scopeOperation, scopedMatcher } from '../../main/ts/usecases/analysis/plugin-scope.js';
import { registeredPlugin } from '../../main/ts/usecases/analysis/registered-plugin.js';

const base = { id: 'example', api: '1', version: '1', operations: [], produces: [], kinds: ['analysis'] as const };
const registration = { use: 'example', builtIn: false, versionSource: 'manifest' };
const scoped = (scope: { include?: string[]; exclude?: string[] }) => registeredPlugin(base, { ...registration, ...scope });
const other: DataContract<string> = { id: 'example.other/v1', accepts: (value): value is string => typeof value === 'string' };
const inScope = (path: string) => path.startsWith('src/');

function operation(inputs: Operation['inputs']): Operation {
  return { id: 'check', role: 'inspection', inputs, output: other, implementation: 'v1',
    execute: context => Object.fromEntries(Object.keys(inputs).map(port => [port, context.read(port, inputs[port] as DataContract<unknown>)])), };
}

const run = (scopedOperation: Operation, values: Readonly<Record<string, unknown>>) =>
  scopedOperation.execute({ read: <T>(port: string) => values[port] as T }) as Record<string, unknown>;

test('a plugin scope lists only the include and exclude globs the plugin was configured with', () => {
  assert.equal(pluginScope(base), undefined);
  assert.equal(pluginScope(registeredPlugin(base, registration)), undefined);
  assert.deepEqual(pluginScope(scoped({ include: ['src/**'] })), { include: ['src/**'] });
  assert.deepEqual(pluginScope(scoped({ exclude: ['**/*.test.js'] })), { exclude: ['**/*.test.js'] });
  assert.deepEqual(pluginScope(scoped({ include: [], exclude: ['a'] })), { include: [], exclude: ['a'] });
});

test('a scoped matcher takes the default for what is not configured, and an exclusion wins over an inclusion', () => {
  assert.equal(scopedMatcher(base, inScope)('lib/a.js'), false);
  assert.equal(scopedMatcher(scoped({ exclude: ['src/gen/**'] }), inScope)('src/gen/a.js'), false);
  assert.equal(scopedMatcher(scoped({ exclude: ['src/gen/**'] }), inScope)('src/a.js'), true);
  assert.equal(scopedMatcher(scoped({ include: ['lib/**'] }), inScope)('lib/a.js'), true);
  assert.equal(scopedMatcher(scoped({ include: ['lib/**'] }), inScope)('src/a.js'), false);
  assert.equal(pathScope(['a/**'], ['a/b/**'], inScope)('a/b/c.js'), false);
  assert.equal(pathScope(undefined, undefined, inScope), inScope);
});

test('an operation is left alone unless its plugin has a scope and it reads a file collection, the changes or the coverage', () => {
  const reading = operation({ files: sourceFiles });
  assert.equal(scopeOperation(base, reading, inScope), reading);
  assert.equal(scopeOperation(scoped({ include: ['src/**'] }), operation({ text: other }), inScope).implementation, 'v1');
  const projected = scopeOperation(scoped({ include: ['src/**'] }), reading, inScope);
  assert.notEqual(projected, reading);
  assert.notEqual(projected.implementation, 'v1');
  assert.notEqual(scopeOperation(scoped({ include: ['lib/**'] }), reading, inScope).implementation, projected.implementation);
  assert.equal(scopeOperation(scoped({ include: ['src/**'] }), reading, inScope).implementation, projected.implementation);
});

test('a scoped operation reads only the files of its scope from a file collection and everything else untouched', () => {
  const files = [{ path: 'src/a.js' }, { path: 'lib/b.js' }];
  const values = { files, text: 'unchanged' };
  const result = run(scopeOperation(scoped({ include: ['src/**'] }), operation({ files: sourceFiles, text: other }), inScope), values);
  assert.deepEqual(result, { files: [{ path: 'src/a.js' }], text: 'unchanged' });
});

test('a scoped operation reads the Git changes and gaps of its scope only', () => {
  const changes: GitChanges = { files: new Map([['src/a.js', [{ first: 1, last: 2 }]], ['lib/b.js', [{ first: 3, last: 3 }]]]),
    gaps: new Map([['src/c.js', 'binary'], ['lib/d.js', 'large']]) };
  const values = { changes };
  const result = run(scopeOperation(scoped({ include: ['src/**'] }), operation({ changes: changesInput }), inScope), values).changes as GitChanges;
  assert.deepEqual([...result.files], [['src/a.js', [{ first: 1, last: 2 }]]]);
  assert.deepEqual([...result.gaps], [['src/c.js', 'binary']]);
});

test('a scoped operation reads the coverage of its scope only, and its excludes also skip everything outside the scope', () => {
  const input: CoverageInput = { text: 'TN:', root: '/r', sourceLines: new Map([['src/a.js', 5], ['lib/b.js', 6]]),
    codeLines: new Map([['src/a.js', new Set([1])], ['lib/b.js', new Set([2])]]),
    functionBodies: new Map([['src/a.js', [[1, 2]]], ['lib/b.js', [[1, 1]]]]),
    unclassified: new Set(['src/a.js', 'lib/b.js']), excludes: path => path === 'src/skip.js' };
  const read = (value: CoverageInput) => run(scopeOperation(scoped({ include: ['src/**'] }), operation({ coverage: lcovInput }), inScope), { coverage: value }).coverage as CoverageInput;
  const result = read(input);
  assert.deepEqual([...result.sourceLines.keys()], ['src/a.js']);
  assert.deepEqual([...result.codeLines!.keys()], ['src/a.js']);
  assert.deepEqual([...result.functionBodies!.keys()], ['src/a.js']);
  assert.deepEqual([...result.unclassified!], ['src/a.js']);
  assert.equal(result.text, 'TN:');
  assert.deepEqual(['src/a.js', 'src/skip.js', 'lib/b.js'].map(path => result.excludes!(path)), [false, true, true]);
  const minimal = read({ text: 'TN:', root: '/r', sourceLines: new Map([['src/a.js', 1]]) });
  assert.equal(minimal.codeLines, undefined);
  assert.equal(minimal.functionBodies, undefined);
  assert.equal(minimal.unclassified, undefined);
  assert.deepEqual(['src/a.js', 'lib/b.js'].map(path => minimal.excludes!(path)), [false, true]);
});
