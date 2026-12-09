import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cases, expectManifest, fixtureDirectory, inspectTree, lines, parser } from './helpers/language.js';
import fortranManifest, { fortran } from '@repometry/language-fortran';
import pascalManifest, { pascal } from '@repometry/language-pascal';
import matlabManifest, { matlab } from '@repometry/language-matlab';
import solidityManifest, { solidity } from '@repometry/language-solidity';

const grammars = [
  [fortranManifest, fortran, ['**/*.f90', '**/*.F90', '**/*.f95', '**/*.F95', '**/*.f03', '**/*.F03', '**/*.f08', '**/*.F08'],
    'fe629e24654c7883bb2df66afdfdcf79bee041fd8f3a810a92d88b943b3a317e'],
  [pascalManifest, pascal, ['**/*.pas', '**/*.dpr', '**/*.lpr'],
    'c9cd5552b993f74f45c291e87fd7d6e8cebad3cbffc813a4e8067e2ce1a8c5c6'],
  [matlabManifest, matlab, ['**/*.m'],
    '242db81943789678e3980e5c6847098b454c22c9e65ab3ad43e48af97715c724'],
  [solidityManifest, solidity, ['**/*.sol'],
    'ac4d44dc54b7a475c2284ae27ab0af932043e2cfd4e200a416b2ac5d40f433d7'],
] as const;

for (const [manifest, grammar, include, sha256] of grammars) {
  const { id, label } = grammar.language;
  test(label + ' ships its pinned grammar and extension selectors', () =>
    expectManifest(manifest, { id: 'language-' + id, tools: { [grammar.tool.package]: grammar.tool.version },
      languages: [[id, include]], asset: grammar.asset, sha256 }));
}

cases('Fortran', parser(fortranManifest, 'Demo.F90'), [{
  name: 'measures module and nested routines without counting interface signatures',
  source: lines(
    "module sample",
    "  interface",
    "    module subroutine only_decl(n)",
    "       integer :: n",
    "    end subroutine",
    "  end interface",
    "  type :: box",
    "     integer :: value",
    "  end type",
    "contains",
    "  subroutine choose(x, y)",
    "    integer :: x, y, i",
    "    if (x > 0 .and. y > 0) then",
    "      do i = 1, y",
    "        if (i == x) return",
    "      end do",
    "    else if (x == 0) then",
    "      y = 0",
    "    end if",
    "  contains",
    "    integer function nested(x)",
    "      integer :: x",
    "      nested = x",
    "    end function nested",
    "  end subroutine",
    "end module",
    "submodule(sample) sm",
    "contains",
    "  module procedure only_decl",
    "    n = 1",
    "  end procedure only_decl",
    "end submodule",
  ),
  expect: {
    classes: 1, recovery: undefined,
    'cyclomaticFunctions:name,line,value': [['sample.choose', 11, 6], ['sample.choose.nested', 21, 1], ['sm.only_decl', 29, 1]],
    'function-parameters:line,endLine,value': [[21, 24, 1], [11, 25, 2], [29, 31, 0]],
  },
}]);

cases('Pascal', parser(pascalManifest, 'Demo.pas'), [{
  name: 'keeps nested procedures separate and counts grouped formal parameters',
  source: lines(
    "unit Sample;",
    "interface",
    "type TBox = class",
    "  procedure Pick(const A, B: Integer);",
    "end;",
    "implementation",
    "procedure TBox.Pick(const A, B: Integer);",
    "  function local(X: Integer): Integer;",
    "  begin",
    "    Result := X;",
    "  end;",
    "begin",
    "  if (A > 0) and (B > 0) then Exit;",
    "  case A of",
    "    1, 2: local(B);",
    "    3: local(A);",
    "  else",
    "    local(0);",
    "  end;",
    "  try local(A); except on E: Exception do raise; end;",
    "end;",
    "end.",
  ),
  expect: {
    classes: 1, recovery: undefined,
    'cyclomaticFunctions:name,line,value': [['TBox.Pick', 7, 6], ['TBox.Pick.local', 8, 1]],
    'function-parameters:line,endLine,value': [[8, 11, 1], [7, 21, 2]],
    'return-statements:anchor,value': [['TBox.Pick.local', 0], ['TBox.Pick', 1]],
  },
}]);

cases('MATLAB', parser(matlabManifest, 'demo.m'), [{
  name: 'measures nested functions, local functions and anonymous handles',
  source: lines(
    "function [a,b] = main(x, ~)",
    "if x > 0 && x < 10",
    "    a = helper(x);",
    "elseif x == 0",
    "    a = 0;",
    "else",
    "    a = 1;",
    "end",
    "b = a;",
    "    function y = helper(n)",
    "        y = n;",
    "    end",
    "end",
    "function y = local(n)",
    "    h = @(x) x & 1;",
    "    y = h(n);",
    "end",
  ),
  expect: {
    classes: 0, recovery: undefined,
    'cyclomaticFunctions:name,line,value': [['main', 1, 4], ['main.helper', 10, 1], ['local', 14, 1], ['local.h', 15, 1]],
    'function-parameters:line,endLine,value': [[10, 12, 1], [1, 13, 2], [15, 15, 1], [14, 17, 1]],
  },
}]);

cases('Solidity', parser(solidityManifest, 'demo.sol'), [{
  name: 'measures executable constructors, modifiers, fallback, receive and functions',
  source: lines(
    "pragma solidity ^0.8.25;",
    "interface IExample { function signature(uint x) external; }",
    "contract Sample {",
    "  constructor(uint x) { if (x > 1) { return; } }",
    "  modifier guarded(uint x) { if (x != 0) { _; } }",
    "  fallback() external payable {}",
    "  receive() external payable {}",
    "  function choose(uint x, uint y) public guarded(x) returns (uint) {",
    "    if (x > 0 && y > 0) return y;",
    "    else if (x == 0) return 1;",
    "    return x > y ? x : y;",
    "  }",
    "}",
  ),
  expect: {
    classes: 2, recovery: undefined,
    'cyclomaticFunctions:name,line,value': [['Sample.constructor', 4, 2], ['Sample.guarded', 5, 2], ['Sample.fallback', 6, 1],
      ['Sample.receive', 7, 1], ['Sample.choose', 8, 5]],
    'function-parameters:line,endLine,value': [[4, 4, 1], [5, 5, 1], [6, 6, 0], [7, 7, 0], [8, 12, 2]],
  },
}]);

cases('MATLAB', parser(matlabManifest, 'distance.m'), [{
  name: 'ends implicitly closed functions at their last executable line',
  source: lines('function y = distance(x)', 'y = abs(x);', '', '% separate trailing notes', ''),
  expect: { recovery: undefined, 'function-parameters:anchor,line,endLine,value': [['distance', 1, 2, 1]] },
}]);

test('an explicit MATLAB include takes precedence over default Objective-C on selected .m paths', async t => {
  assert.deepEqual(matlabManifest.include, []);
  const directory = await fixtureDirectory(t, {
    'matlab/calculate.m': 'function y = calculate(x)\n  y = x + 1;\nend\n',
    'objc/calculate.m': 'int calculate(int x) { return x + 1; }\n',
  });
  const objc = '@repometry/language-objc';
  const matlab = '@repometry/language-matlab';
  const configured = { use: matlab, include: ['matlab/**/*.m'] };
  const defaults = await inspectTree(directory, [objc, matlab], '.repometry/ambiguous-default');
  assert.deepEqual(defaults.pluginData?.inventory?.map(({ path, provider }) => [path, provider]), [
    ['matlab/calculate.m', 'language-objc/parse'], ['objc/calculate.m', 'language-objc/parse'],
  ]);
  const assigned = await inspectTree(directory, [objc, configured], '.repometry/explicit-matlab');
  assert.deepEqual(assigned.pluginData?.inventory?.map(({ path, provider }) => [path, provider]), [
    ['matlab/calculate.m', 'language-matlab/parse'], ['objc/calculate.m', 'language-objc/parse'],
  ]);
  await assert.rejects(inspectTree(directory, [{ use: objc, include: ['**/*.m'] }, configured], '.repometry/ambiguous-explicit'),
    /both include matlab\/calculate\.m/);
});
