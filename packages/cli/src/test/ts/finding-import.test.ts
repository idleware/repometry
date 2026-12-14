import { strict as assert } from 'node:assert';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { inspect } from '../../main/ts/compose/inspect.js';
import { findingImportMethods, importFindings } from '../../main/ts/api/import/finding-import.js';
import { parseSarif } from '../../main/ts/api/import/sarif.js';
import type { FindingInput } from '../../main/ts/api/import/finding-import.js';

test('scanner imports persist normalized private findings and redact secret messages', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'repometry-scanner-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'index.js'), 'export const ready = true;\n');
  const secret = await input({ format: 'sarif', category: 'secret' }, {
    version: '2.1.0', runs: [{ tool: { driver: { name: 'example-scanner', semanticVersion: '2.0.1' } },
      originalUriBaseIds: { '%SRCROOT%': { uri: pathToFileURL(`${root}/`).href } },
      artifacts: [{ location: { uri: 'index.js', uriBaseId: '%SRCROOT%' } }],
      results: [
        { ruleId: 'token-present', level: 'error', message: { text: 'private-example-test-value' }, locations: [
          { physicalLocation: { artifactLocation: { index: 0 }, region: { startLine: 1 } } },
        ] },
        { ruleId: 'suppressed-rule', message: { text: 'ignored' }, suppressions: [{ status: 'accepted' }] },
      ],
    }],
  });
  const eslint = await input({ format: 'eslint', category: 'lint' }, [{ filePath: join(root, 'index.js'), messages: [
    { ruleId: 'example', severity: 1, message: 'Example lint finding', line: 1 },
  ] }, { filePath: join(root, 'vendor', 'skip.js'), messages: [
    { ruleId: 'example', severity: 2, message: 'Excluded finding', line: 1 },
  ] }]);
  const osv = await input({ format: 'osv', category: 'dependency' }, { results: [{ source: { path: 'package-lock.json' }, packages: [{
    package: { name: 'example-package', version: '1.0.0' },
    vulnerabilities: [{ id: 'OSV-A' }, { id: 'GHSA-A' }, { id: 'OSV-B' }],
    groups: [{ ids: ['OSV-A', 'GHSA-A'], aliases: ['CVE-2000-0000'], max_severity: '7.9' }],
  }] }] });
  const output = join(root, '.repometry');
  const report = await inspect({ directory: root, output, source: { workingTree: true }, exclude: ['vendor'], findingInputs: [secret, eslint, osv] });
  assert.deepEqual(report.findings?.map(({ tool, rule, path, level, category }) => [tool, rule, path, level, category]), [
    ['example-scanner', 'token-present', 'index.js', 'high', 'secret'],
    ['eslint', 'example', 'index.js', 'medium', 'lint'],
    ['osv-scanner', 'CVE-2000-0000', 'package-lock.json', 'high', 'dependency'],
    ['osv-scanner', 'OSV-B', 'package-lock.json', 'unknown', 'dependency'],
  ]);
  assert.equal(report.findings?.[0]?.message, 'Potential secret reported by a scanner');
  const bytes = await readFile(join(output, 'working-trees', report.subject.id, 'report.json'), 'utf8');
  assert.ok(!bytes.includes('private-example-test-value') && !bytes.includes(root));
  assert.equal(findingImportMethods(report.appliedConfig.findingImports).length, 3);
  const outOfScope = await importFindings(osv, root, () => false, new Set(['index.js']));
  assert.equal(outOfScope.metadata.unmapped, 2);
  assert.deepEqual(outOfScope.findings, []);

  async function input(variant: Omit<FindingInput, 'file'>, json: unknown): Promise<FindingInput> {
    const file = join(root, `${variant.format}.json`);
    await writeFile(file, JSON.stringify(json));
    return { ...variant, file } as FindingInput;
  }
});

const sarif = (results: unknown[], driver: object = {}, run: object = {}) =>
  ({ version: '2.1.0', runs: [{ tool: { driver: { name: 'scan', ...driver } }, ...run, results }] });
const at = (uri: string, region?: object, uriBaseId?: string) =>
  ({ physicalLocation: { artifactLocation: { uri, ...(uriBaseId && { uriBaseId }) }, ...(region && { region }) } });
const summary = (value: unknown) => parseSarif(value, 'security', '/repo').items.map(item => item && [item.rule, item.level, item.message, item.path, item.line]);

test('SARIF results take their rule and level from the rule descriptor found by index or by ID, and a result level wins', () => {
  const rules = [{ id: 'R0', defaultConfiguration: { level: 'note' } }, { id: 'R1', defaultConfiguration: { level: 'error' } },
    { name: 'no id', defaultConfiguration: { level: 'warning' } }, 'junk', { id: '  ' }];
  assert.deepEqual(summary(sarif([
    { ruleId: 'R0', message: { text: 'by id' } }, { ruleIndex: 1, message: { text: 'by index' } },
    { ruleId: 'R0', level: 'warning', message: { text: 'own level' } }, { ruleId: 'R0', level: 'none', message: { text: 'none' } },
    { ruleId: 'missing', message: { text: 'unknown rule' } },
  ], { rules })).map(row => row!.slice(0, 3)), [
    ['R0', 'low', 'by id'], ['R1', 'high', 'by index'], ['R0', 'medium', 'own level'], ['R0', 'unknown', 'none'],
    ['missing', 'unknown', 'unknown rule'],
  ]);
});

test('a SARIF rule index that finds no descriptor leaves the lookup to the rule ID', () => {
  const rules = [{ id: 'R0', defaultConfiguration: { level: 'note' } }, 'junk', { id: 'R1', defaultConfiguration: { level: 'error' } }];
  assert.deepEqual(summary(sarif([
    { ruleIndex: 9, ruleId: 'R1', message: { text: 'out of range' } }, { ruleIndex: 1, ruleId: 'R1', message: { text: 'not a descriptor' } },
    { ruleIndex: 9, message: { text: 'no ID' } },
  ], { rules })).map(row => row!.slice(0, 3)), [
    ['R1', 'high', 'out of range'], ['R1', 'high', 'not a descriptor'], ['(unclassified)', 'unknown', 'no ID'],
  ]);
});

test('SARIF messages fall back from text to markdown, to the message ID, and to a placeholder', () => {
  assert.deepEqual(summary(sarif([{ message: { text: 'T', markdown: 'M' } }, { message: { markdown: 'M' } }, { message: { id: 'I' } },
    { message: {} }, { message: { text: '  ' } }])).map(row => row![2]), ['T', 'M', 'I', '(missing message)', '(missing message)']);
  assert.throws(() => parseSarif(sarif([{ ruleId: 'x' }]), 'security', '/repo'), /Expected scanner object/);
});

test('a SARIF run that reports an unsuccessful invocation is rejected, a successful or silent one is read', () => {
  const invocations = (...rows: object[]) => sarif([{ message: { text: 'm' } }], {}, { invocations: rows });
  assert.throws(() => parseSarif(invocations({ executionSuccessful: true }, { executionSuccessful: false }), 'security', '/repo'),
    /SARIF run reports an execution failure/);
  assert.equal(summary(invocations({ executionSuccessful: true }, {})).length, 1);
});

test('SARIF locations resolve against the repository and its base IDs, and a primary location outside it drops the result', () => {
  const bases = { A: { uri: 'file:///repo/sub/' }, B: { uri: 'dir/', uriBaseId: 'A' }, C: { uriBaseId: 'C' }, D: { uri: 'x/', uriBaseId: 'E' },
    F: { uri: 'https://example.com/' }, '%SRCROOT%': { uri: 'file:///repo/' } };
  const based = (uriBaseId: string, uri = 'a.js') => ({ message: { text: uriBaseId }, locations: [at(uri, undefined, uriBaseId)] });
  const rows = summary(sarif([
    { message: { text: 'relative' }, locations: [at('src/a.js', { startLine: 3, endLine: 5 })] },
    { message: { text: 'file' }, locations: [at('file:///repo/b.js')] },
    ...['http://[bad', 'https://example.com/a.js', 'a.js?x=1', 'a.js#L1', 'file:///etc/passwd', '../x.js'].map(uri => ({ message: { text: uri }, locations: [at(uri)] })),
    { message: { text: 'second' }, locations: [at('http://[bad'), at('c.js', { startLine: 3 })] },
    based('A'), based('B', 'b.js'), based('C'), based('D'), based('F'), based('NOPE'), based('%SRCROOT%'),
  ], {}, { originalUriBaseIds: bases }));
  assert.deepEqual(rows.map(row => row && [row[2], row[3], row[4]]), [
    ['relative', 'src/a.js', 3], ['file', 'b.js', undefined], null, null, null, null, null, null, ['second', 'c.js', 3],
    ['A', 'sub/a.js', undefined], ['B', 'sub/dir/b.js', undefined], null, null, null, null, ['%SRCROOT%', 'a.js', undefined],
  ]);
});

test('SARIF results of another kind or with an accepted or undecided suppression are skipped', () => {
  assert.deepEqual(summary(sarif([{ kind: 'pass', message: { text: 'pass' } }, { kind: 'fail', message: { text: 'fail' } },
    { kind: 'open', message: { text: 'open' } }, { message: { text: 'accepted' }, suppressions: [{ status: 'accepted' }] },
    { message: { text: 'undecided' }, suppressions: [{}] }, { message: { text: 'rejected' }, suppressions: [{ status: 'rejected' }] },
    { message: { text: 'review' }, suppressions: [{ status: 'underReview' }] }])).map(row => row![2]), ['fail', 'rejected', 'review']);
  assert.throws(() => parseSarif({ version: '2.0.0', runs: [] }, 'security', '/repo'), /Unknown SARIF version/);
});
