import assert from 'node:assert/strict';
import { test } from 'node:test';
import { definitions } from '@repometry/core/internal/model/measurement.js';
import plugin from '@repometry/language-cpp';
import { cases, compareClones, expectManifest, fixtureDirectory, inspectTree, lines, parser, recovery } from './helpers/language.js';

const defaultGlobs = ['**/*.cc', '**/*.cpp', '**/*.cxx', '**/*.hpp', '**/*.hh'];
const packageName = '@repometry/language-cpp';
const cPackage = '@repometry/language-c';
const parse = parser(plugin, 'example.cc');

test('CPP shorthand fallback keeps the path without scoring a conditional', async () => {
  const result = await parse(`int fallback(int a, int b) { return a ?: b; }
int choose(int a, int b, int c) { return a ? b : c; }`);
  assert.deepEqual(result.cognitiveFunctions?.map(row => row.value), [0, 1]);
  assert.deepEqual(result.cyclomaticFunctions?.map(row => row.value), [2, 2]);
  assert.deepEqual(result.observations?.filter(row => row.check === 'nested-control-flow').map(row => row.anchor), ['choose']);
});


const declarations = lines(
  'namespace api::v1 {', 'class Forward;', 'struct Opaque;', 'enum class Mode { read, write };', '',
  'template<class T>', 'class Box {', '    T value{};', 'public:', '    Box() = default;',
  '    int apply(T input) const {', '        auto callback = [input]() noexcept { return input + 1; };',
  '        return callback();', '    }', '    int outlined() const;',
  '    struct Nested { int active() const { return 1; } };', '};', '', 'template<class T>',
  'int Box<T>::outlined() const { return 2; }', '', 'class Guard {', 'public:',
  '    Guard() try {} catch (...) {}', '    Guard(const Guard&) = delete;', '    ~Guard() {}', '};', '}',
);

const validNeighbor = lines(
  '#define RETURN_IF(value) if ((value)) return 1;',
  'namespace api {', 'class Choice {', 'public:', '    int affected(bool value) {', '        RETURN_IF(value)',
  '        return 0;', '    }', '    int intact(bool value) { return value ? 1 : 0; }', '};', '}',
);

test('C++ exposes definite suffixes', async () => {
  await expectManifest(plugin, { id: 'language-cpp', tools: { 'tree-sitter-cpp': '0.23.4' }, languages: [['cpp', defaultGlobs]] });
  assert.deepEqual(plugin.languages?.[0]?.include.map(pattern => pattern.slice(4)), ['.cc', '.cpp', '.cxx', '.hpp', '.hh']);
  assert.match(plugin.create().operations[0]!.implementation!, /tree-sitter-root-recovery/);
});

const prefix = 'const char *label = "🎛"; ';

cases('C++', parse, [{
  name: 'provider can parse an explicit .h', source: 'namespace ns {}\n', path: 'explicit.h', expect: { classes: 0 },
}, {
  name: 'provider leaves .c to C', source: 'int x = 0;\n', path: 'other.c', rejects: { message: 'No grammar for other.c' },
}, {
  name: 'measures qualified definitions, lambdas, and function-try bodies', source: declarations,
  expect: {
    recovery: undefined, classes: 4, functions: 6,
    cyclomaticFunctions: [
      { name: 'api::v1::Box.apply', line: 11, column: 5, value: 1 },
      { line: 12, column: 25, value: 1 },
      { name: 'api::v1::Box.Nested.active', line: 16, column: 21, value: 1 },
      { name: 'api::v1::Box<T>::outlined', line: 20, column: 1, value: 1 },
      { name: 'api::v1::Guard.Guard', line: 24, column: 5, value: 2 },
      { name: 'api::v1::Guard.~Guard', line: 26, column: 5, value: 1 },
    ],
    'cognitiveFunctions:value': [0, 0, 0, 0, 1, 0],
    'function-parameters:value': [0, 1, 0, 0, 0, 0],
    'return-statements:value': [1, 1, 1, 1, 0, 0],
  },
}, {
  name: 'counts constructors, conversion operators, defaults, pointer returns and parameter packs',
  source: lines(
    'namespace api {', 'struct Box {', '  int n;', '  Box(int value): n(value ? value : 0) {}',
    '  explicit operator bool() const { return n != 0; }', '  Box& operator=(const Box& rhs) { return *this; }',
    '  int test(int x = 0, void (*callback)(int)=nullptr, ...) { return x; }', '};',
    'int (*factory(int a, int b))(short) { return nullptr; }',
    'template<class... Types> int packed(Types... inputs) { return sizeof...(inputs); }',
    'auto generic = []<typename T>(T x, auto... xs) -> int { return 1; };',
    'auto empty = [] { return 0; };', 'void unit(void) {}', '}',
  ),
  expect: {
    recovery: undefined,
    'cyclomaticFunctions:name,value': [
      ['api::Box.Box', 2], ['api::Box.operator bool', 1], ['api::Box.operator=', 1], ['api::Box.test', 1],
      ['api::factory', 1], ['api::packed', 1], [undefined, 1], [undefined, 1], ['api::unit', 1],
    ],
    'function-parameters:value': [1, 0, 1, 3, 2, 1, 2, 0, 0],
  },
}, {
  name: 'measures range loops, exceptions, conditionals and switch without directive decisions',
  source: lines(
    'int control(int *range, bool a, bool b, bool c) {',
    '#if defined(F) && defined(G)', '  for(auto n : {1, 2}) { if(a and (b or c)) break; }',
    '#elif defined(H) || defined(J)', '  if(a) { return 1; } else if (b) { return 2; } else { return 3; }',
    '#endif', '  for(int i = 0; i < 2; i++) {', '    while(a) { do { goto last; } while(false); }', '  }',
    '  try { return 2; } catch (const int&) { return 1; } catch(...) { return 0; }',
    '  switch(*range) { case 1: case 2: break; default: break; }', 'last:', '  return a ? 1 : b ? 2 : 3;', '}',
  ),
  expect: {
    recovery: undefined,
    cyclomaticFunctions: [{ name: 'control', line: 1, column: 1, value: 16 }],
    cognitiveFunctions: [{ name: 'control', line: 1, column: 1, value: 21 }],
    'boolean-logic:line,value': [[3, 2]], 'nested-control-flow:value': [3], 'return-statements:value': [7],
  },
}, {
  name: 'keeps lambda decisions inside the lambda and registers written coroutine returns',
  source: lines(
    'int f() {',
    '  auto callback = [](bool a, bool b, bool c) { if (a && b && c) return 1; return 0; };',
    '  return callback(true, false, false);', '}',
    'auto coroutine() { co_return 1; }',
  ),
  expect: {
    cyclomaticFunctions: [
      { name: 'f', line: 1, column: 1, value: 1 }, { line: 2, column: 19, value: 4 },
      { name: 'coroutine', line: 5, column: 1, value: 1 },
    ],
    'cognitiveFunctions:value': [0, 2, 0], 'return-statements:value': [2, 1, 1],
  },
}, {
  name: 'classifies raw strings as code and ignores unrelated comment-only lines',
  source: [
    '// a comment', '/* spanning', '   two lines */', '', 'const char *literal = R"tag(/*',
    '// raw string content', '*/)tag"; // mixed', prefix + 'int f() { return 0; }', '',
  ].join('\r\n'),
  expect: {
    lines: 8, commentLines: 3, codeLines: [5, 6, 7, 8],
    cyclomaticFunctions: [{ name: 'f', line: 8, column: [...prefix].length + 1, value: 1 }],
  },
}, {
  name: 'recovery preserves an intact nested member', source: validNeighbor,
  expect: {
    classes: 0, functions: 1, cyclomaticFunctions: [{ name: 'api::Choice.intact', line: 9, column: 5, value: 2 }],
    recovery: { omitted: 2, reason: 'Expected ";"', location: 'line 6, column 25' },
  },
}, {
  name: 'recovery exposes the macro limit',
  source: lines('#define RETURN_IF(value) if ((value)) return 1;', '',
    'int score(bool value) {', '    RETURN_IF(value);', '    return 0;', '}'),
  expect: { recovery: undefined, cyclomaticFunctions: [{ name: 'score', line: 3, column: 1, value: 1 }] },
}, {
  name: 'recovery keeps line details when definitions disappear', source: lines('/* comment */', 'int missing( {'), path: 'bad.hpp',
  expect: { classes: undefined, functions: undefined, lines: 2, commentLines: 1, codeLines: [2] },
  then: facts => assert.ok(recovery(facts)),
}, {
  name: 'rejects invalid UTF-8', source: Uint8Array.of(0xff), rejects: { code: 'ERR_ENCODING_INVALID_ENCODED_DATA' },
}]);

test('C++ clone tokens preserve operators and exact raw-string contents', async () => {
  const fixture = (name: string, content: string, op = '+', format = false) => lines(
    'int ' + name + '(int x) {', ...(format ? ['  /* annotation */', ''] : []), '  int total = 0;',
    '  const char *label = R"tag(' + content + ')tag";',
    ...Array.from({ length: 14 }, (_, index) => '  total = total ' + op + (format ? '  ' : ' ') + index + ' * x;'),
    '  return total;', '}',
  );
  const { original } = await compareClones(parse, 'cpp-tokens/v1', candidates => candidates.find(item => item.start === 0), {
    original: fixture('f', 'old'), formatted: fixture('f', 'old', '+', true),
    renamed: fixture('g', 'new'), operator: fixture('f', 'old', '-'),
  }, { exact: { formatted: true, renamed: false }, similar: { renamed: true, operator: false } });
  assert.deepEqual([original.line, original.endLine, original.codeLines], [1, 19, 19]);
});

test('C++ takes explicitly included headers regardless of C and C++ plugin order', async t => {
  const directory = await fixtureDirectory(t, {
    'include/plain.h': 'extern int plain(void);\n',
    'include/bridge.h': 'namespace bridge { template<class T> T copy(T x) { return x; } }\n',
    'main.cc': validNeighbor,
    'inline.hpp': 'inline int get() { return 0; }\n',
  });
  const run = (name: string, plugins: Parameters<typeof inspectTree>[1]) => inspectTree(directory, plugins, name);
  const assignment = (report: Awaited<ReturnType<typeof inspectTree>>) => Object.fromEntries(
    report.pluginData?.inventory?.flatMap(({ path, provider }) => provider ? [[path, provider]] : []) ?? [],
  );
  assert.deepEqual(assignment(await run('cpp', [packageName])), {
    'inline.hpp': 'language-cpp/parse', 'main.cc': 'language-cpp/parse',
  });
  const defaultAssignment = {
    'include/bridge.h': 'language-c/parse', 'include/plain.h': 'language-c/parse',
    'inline.hpp': 'language-cpp/parse', 'main.cc': 'language-cpp/parse',
  };
  assert.deepEqual(assignment(await run('both', [cPackage, packageName])), defaultAssignment);
  assert.deepEqual(assignment(await run('reverse-defaults', [packageName, cPackage])), defaultAssignment);

  const pathname = 'include/bridge.h';
  const headerOverride = { use: packageName, include: [...defaultGlobs, pathname] };
  const explicitAssignment = { ...defaultAssignment, [pathname]: 'language-cpp/parse' };
  const orders = [[cPackage, headerOverride], [headerOverride, cPackage]];
  for (const [index, plugins] of orders.entries()) {
    const report = await run('explicit-' + index, plugins);
    assert.equal(report.status, 'complete');
    assert.deepEqual(report.scope, { files: 4, parsed: 4, recovered: 1 });
    assert.deepEqual(assignment(report), explicitAssignment);
    assert.equal(report.measurements.find(row => row.path === pathname && row.definition === definitions.functions)?.value, 1);
    assert.deepEqual(report.diagnostics.map(row => [row.path, row.operation]), [['main.cc', 'source/recovered']]);
  }
  const excluded = await run('excluded', [
    { use: packageName, include: [...defaultGlobs, pathname], exclude: [pathname] }, cPackage,
  ]);
  assert.deepEqual(assignment(excluded), defaultAssignment);
  const headerOnly = await run('header-only', [{ use: packageName, include: [pathname] }]);
  assert.deepEqual(assignment(headerOnly), { 'include/bridge.h': 'language-cpp/parse' });
});
