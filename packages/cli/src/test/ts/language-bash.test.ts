import assert from 'node:assert/strict';
import { test } from 'node:test';
import plugin from '@repometry/language-bash';
import { cases, compareClones, expectManifest, fixtureDirectory, inspectTree, lines, parser, spans, tokenHash, grammarAsset } from './helpers/language.js';

const parse = parser(plugin, 'fixture.bash');
const outerError = lines('{', 'before() { :; }', 'broken() { ) }', 'after() { return 0; }');

const clones = lines(
  "score() {",
  "  # This comment is not a clone token.",
  "  local amount=31",
  "  local title='first'",
  "  local raw=$'second\\n'",
  "  local key=\"label\"",
  "  count=0",
  "  while (( count < 3 )); do",
  "    (( count++ ))",
  "    echo \"$title\"",
  "  done",
  "  if [[ $amount -gt 0 ]]; then",
  "    printf '%s\\n' \"$title\"",
  "  else",
  "    printf '%s\\n' \"$key\"",
  "  fi",
  "  return 0",
  "}",
);

test('Bash advertises only the two Bash suffixes and the exact official artifact', async () => {
  await expectManifest(plugin, { id: 'language-bash', tools: { 'tree-sitter-bash': '0.25.1' },
    languages: [['bash', ['**/*.sh', '**/*.bash']]],
    asset: grammarAsset('bash'), sha256: '8292919c88a0f7d3fb31d0cd0253ca5a9531bc1ede82b0537f2c63dd8abe6a7a' });
  assert.equal(plugin.languages?.[0]?.syntax, undefined);
});

cases('Bash', parse, [{
  name: 'rejects .zsh', source: 'f() { :; }', path: 'fixture.zsh', rejects: /No grammar for fixture.zsh/,
}, {
  name: 'rejects .bashrc', source: 'f() { :; }', path: '.bashrc', rejects: /No grammar for \.bashrc/,
}, {
  name: 'counts bodyful functions across brace, keyword and subshell forms',
  source: 'first() { :; }\nfunction second { :; }\nfunction third() ( : )\n',
  expect: {
    functions: 3, classes: undefined,
    cyclomaticFunctions: [
      { name: 'first', line: 1, column: 1, value: 1 },
      { name: 'second', line: 2, column: 1, value: 1 },
      { name: 'third', line: 3, column: 1, value: 1 },
    ],
    'function-parameters': [['first', 1, 1, 0], ['second', 2, 2, 0], ['third', 3, 3, 0]],
  },
}, {
  name: 'counts if alternatives, lexical switch entries, loops, ternaries and short-circuit operators',
  path: 'fixture.sh',
  source: lines(
    "choose() {",
    "  if [ \"$1\" = on ] && test -n \"$2\"; then",
    "    echo \"$2\"",
    "  elif [ \"$1\" = off ]; then",
    "    return 1",
    "  else",
    "    case \"$1\" in",
    "      test|debug) echo test ;;",
    "      *) return 2 ;;",
    "    esac",
    "  fi",
    "}",
    "",
    "looping() {",
    "  for item in \"$@\"; do",
    "    until test -n \"$item\"; do break; done",
    "  done",
    "  for ((index=0; index<2; index++)); do",
    "    if [[ \"$index\" = 0 || \"$index\" = 1 ]]; then",
    "      return 0",
    "    fi",
    "  done",
    "  (( out = index > 0 ? 1 : 2 ))",
    "}",
  ),
  expect: {
    // Branch points are if, elif, &&, and one non-wildcard case in choose.
    // looping adds three loops, if, ||, and the arithmetic ternary.
    'cyclomaticFunctions:name,value': [['choose', 5], ['looping', 7]],
    'cognitiveFunctions:value': [6, 8],
    'nested-control-flow': [['choose', 7, 10, 2], ['looping', 16, 16, 2]],
    'boolean-logic': [['choose', 2, 2, 1], ['looping', 19, 19, 1]],
    'return-statements': [['choose', 1, 12, 2], ['looping', 14, 24, 1]],
  },
}, {
  name: 'distinguishes an unquoted case wildcard from escaped and quoted star patterns',
  source: 'fn() { case "$1" in ("*") :;; (\\*) :;; ([*]) :;; (x|*) :;; esac; }\n',
  expect: { 'cyclomaticFunctions:value': [4], 'cognitiveFunctions:value': [1] },
}, {
  name: 'counts literal return commands without claiming positional arguments as formal parameters',
  source: "say() { printf '%s\\n' return; command return 1; return \"$1\"; }\n",
  expect: { 'return-statements': [['say', 1, 1, 1]], 'function-parameters': [['say', 1, 1, 0]] },
}, {
  name: 'keeps the shebang and comments as line facts and counts Unicode columns in original CRLF source',
  source: '#!/bin/bash\r\ncafé() { printf "%s" "😀"; naïve() { :; }; }\r\n# comment\r\n',
  expect: {
    lines: 3, commentLines: 2, codeLines: [2],
    cyclomaticFunctions: [
      { name: 'café', line: 2, column: 1, value: 1 },
      { name: 'café.naïve', line: 2, column: 27, value: 1 },
    ],
  },
}, {
  name: 'uses P0 recovery to keep an intact sibling and a physical diagnostic',
  source: 'bad() { : && ; }\ngood() { :; }\n',
  expect: {
    functions: 1, cyclomaticFunctions: [{ name: 'good', line: 2, column: 1, value: 1 }],
    recovery: { reason: 'Unexpected syntax', location: 'line 1, column 13', omitted: 1 },
  },
}, {
  name: 'keeps intact Bash declarations inside a root error',
  source: outerError,
  expect: {
    functions: 2, 'cyclomaticFunctions:name,line,value': [['before', 2, 1], ['after', 4, 1]],
    'function-parameters:line,endLine': [[2, 2], [4, 4]], 'clones:candidates': [],
    recovery: { reason: 'Unexpected syntax', location: 'line 3, column 12', omitted: 0, omittedCountIncomplete: true },
  },
}, {
  name: 'reports the grammar error on a case pattern with a quoted space beside wildcards',
  source: "probe() { case \"$word\" in --*' '*) :;; *) :;; esac; }\n",
  expect: { functions: undefined, recovery: { reason: 'Unexpected syntax', location: 'line 1, column 32', omitted: 0 } },
}, {
  name: 'keeps line facts when extglob damage hides functions entirely',
  source: 'bad() { [[ $OSTYPE == *@(bsd|darwin)* ]] || return 1; }\ngood() { :; }\n',
  expect: {
    codeLines: [1, 2], lines: 2, functions: undefined, cyclomaticFunctions: undefined, clones: undefined,
    recovery: { reason: 'Unexpected syntax', location: 'line 1, column 25', omitted: 0 },
  },
}, {
  name: 'rejects invalid UTF-8', source: Buffer.from([0xff]), rejects: { code: 'ERR_ENCODING_INVALID_ENCODED_DATA' },
}]);

test('Bash pins exact clone spans and normalizes literals and variables while preserving command spelling', async () => {
  assert.deepEqual(spans((await parse(clones)).clones!.candidates), [[0, 321, 1, 18, 69, 17], [8, 321, 1, 18, 66, 17]]);
  const { original } = await compareClones(parse, 'bash-tokens/v1', candidates => candidates[1], {
    original: clones,
    formatted: clones.replace('local amount', 'local   amount').replace('This comment', 'Changed comment'),
    renamed: clones.replaceAll('amount', 'size').replaceAll('title', 'name').replaceAll('count', 'index')
      .replace('31', '81').replace("'first'", "'changed'").replace('second', 'different').replace('label', 'text'),
    command: clones.replace('echo "$title"', 'printf "$title"'),
  }, { exact: { formatted: true, renamed: false }, similar: { formatted: true, renamed: true, command: false } });
  assert.equal(original.exact, tokenHash([
    '{', 'local amount = 31', "local title = 'first'", "local raw = $'second\\n'", 'local key = " label "',
    'count = 0', 'while (( count < 3 )) ; do', '(( count ++ ))', 'echo " $ title "', 'done',
    'if [[ $ amount -gt 0 ]] ; then', "printf '%s\\n' \" $ title \"", 'else',
    "printf '%s\\n' \" $ key \"", 'fi', 'return 0', '}',
  ]));
});

test('Bash reports an unknown number of omissions after a root syntax error', async t => {
  const directory = await fixtureDirectory(t, { 'partial.bash': outerError });
  const report = await inspectTree(directory, ['@repometry/language-bash']);
  assert.deepEqual(report.scope, { files: 1, parsed: 1, recovered: 1 });
  assert.match(report.diagnostics[0]!.message, /line 3, column 12\. Some declarations may be missing\./);
});
