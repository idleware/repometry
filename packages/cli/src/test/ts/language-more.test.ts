import assert from 'node:assert/strict';
import { test } from 'node:test';
import objcManifest, { objc } from '@repometry/language-objc';
import powershellManifest, { powershell } from '@repometry/language-powershell';
import haskellManifest, { haskell } from '@repometry/language-haskell';
import erlangManifest, { erlang } from '@repometry/language-erlang';
import { cases, expectManifest, fixtureDirectory, inspectTree, lines, parser } from './helpers/language.js';

const grammars = [
  [objcManifest, objc, ['**/*.m'], 'ede2d58688f085d4d36ccdf7f2b50aa61f70ea4f134dd3741c23ad857473a148'],
  [powershellManifest, powershell, ['**/*.ps1', '**/*.psm1', '**/*.psd1'], 'b4457a5c369429b3d17f0070dda1744ebe82a189eeddeeb13e68a07ff8d67388'],
  [haskellManifest, haskell, ['**/*.hs'], 'ebe100cd62cf0d6e11195a8a11a718d9f3e5693ab341af2885c9aa8e36978441'],
  [erlangManifest, erlang, ['**/*.erl', '**/*.hrl'], '150bc11ee3c08b8c75b57538f654fdee08dd5b52f074c5cb7f624aec15620635'],
] as const;

for (const [manifest, grammar, include, sha256] of grammars) {
  const { id, label } = grammar.language;
  test(label + ' advertises its extensions and ships its pinned grammar', () =>
    expectManifest(manifest, { id: 'language-' + id, tools: { [grammar.tool.package]: grammar.tool.version },
      languages: [[id, include]], asset: grammar.asset, sha256 }));
}

cases('Objective-C', parser(objcManifest, 'worker.m'), [{
  name: 'measures selectors, C functions, and blocks',
  source: lines('@interface Worker', '- (void)reset;', '@end', '@implementation Worker',
    '- (int)count:(int)base extra:(int)add {', '  if (base && add) return base + add;', '  return 0;', '}',
    '- (void)reset {}', '@end',
    'int value(void) {', '  int (^read)(void) = ^{ return 1; };', '  return read();', '}'),
  expect: {
    classes: 1,
    'cyclomaticFunctions:name,line,value': [['Worker.count:extra:', 5, 3], ['Worker.reset', 9, 1],
      ['value', 11, 1], [undefined, 12, 1]],
    'function-parameters:value': [2, 0, 0, 0],
    recovery: undefined,
  },
}]);

test('Objective-C takes only the headers explicitly assigned by the profile', async t => {
  const directory = await fixtureDirectory(t, {
    'worker.m': '@implementation Worker\n- (void)reset {}\n@end\n',
    'bridge.h': 'extern int count(void);\n',
    'plain.h': 'extern int plain(void);\n',
  });
  const objcPackage = '@repometry/language-objc';
  const cPackage = '@repometry/language-c';
  const override = { use: objcPackage, include: ['**/*.m', 'bridge.h'] };
  for (const [index, plugins] of [[objcPackage, cPackage], [cPackage, override], [override, cPackage]].entries()) {
    const report = await inspectTree(directory, plugins, 'objc-headers-' + index);
    const assignment = Object.fromEntries(
      report.pluginData?.inventory?.flatMap(({ path, provider }) => provider ? [[path, provider]] : []) ?? [],
    );
    assert.deepEqual(assignment, {
      'worker.m': 'language-objc/parse',
      'bridge.h': index === 0 ? 'language-c/parse' : 'language-objc/parse',
      'plain.h': 'language-c/parse',
    });
  }
});

const shellSource = lines('function Get-Sample {', '  param([int]$Number)', '  # classify',
  '  if ($Number -gt 3 -AnD $Number -lt 6) { ReTuRn 1 }',
  '  elseif ($Number -eq 1) { return 0 }', '  else { return 2 }', '}');
cases('PowerShell', parser(powershellManifest, 'profile.psm1'), [{
  name: 'counts case-insensitive control flow and reads a BOM-marked UTF-16 script',
  source: Buffer.from('\uFEFF' + shellSource.replaceAll('\n', '\r\n'), 'utf16le'),
  expect: { commentLines: 1, 'cyclomaticFunctions:name,line,value': [['Get-Sample', 1, 4]],
    'function-parameters:value': [1], 'return-statements:value': [3], recovery: undefined },
}, {
  name: 'reads a module-data file without reporting script functions',
  path: 'Sample.psd1',
  source: lines("@{ RootModule = 'Sample.psm1'; ModuleVersion = '1.0' }"),
  expect: { functions: 0, recovery: undefined },
}]);

cases('Haskell', parser(haskellManifest, 'Example.hs'), [{
  name: 'measures guards, infix logical operators, and case alternatives',
  source: lines('module Example where', '-- explain', 'pick x | x > 0 && x < 5 = 0', '       | otherwise = 1',
    'choose x = case x of', '  0 -> 1', '  a -> a'),
  expect: { commentLines: 1, 'cyclomaticFunctions:name,line,value': [['pick', 3, 4], ['choose', 5, 3]],
    'function-parameters:line,endLine,value': [[3, 4, 1], [5, 7, 1]], recovery: undefined },
}]);

cases('Erlang', parser(erlangManifest, 'example.erl'), [{
  name: 'measures clauses, guards and case arms',
  source: lines('-module(example).', '% explain', 'pick(N) when N > 0 andalso N < 5 -> N;',
    'pick(N) -> case N of', '    0 -> 1;', '    _ -> 0', 'end.'),
  expect: { commentLines: 1, 'cyclomaticFunctions:name,line,value': [['pick', 3, 3], ['pick', 4, 3]],
    'function-parameters:line,endLine,value': [[3, 3, 1], [4, 7, 1]], recovery: undefined },
}, {
  name: 'reads headers containing records',
  path: 'example.hrl',
  source: lines('-record(entry, {id, label = ""}).'),
  expect: { functions: 0, recovery: undefined },
}]);
