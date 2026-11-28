import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { codeStructure } from '@repometry/core';
import type { CodeStructure } from '@repometry/core';
import { recoveredSyntax } from '@repometry/core/internal/model/code-structure.js';
import type { RecoveryDetails, StructuralCheck } from '@repometry/core/internal/model/code-structure.js';
import plugin, { bash } from '@repometry/language-bash';

const control = [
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
  "",
].join('\n');

const clones = [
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
  "",
].join('\n');

const [operation] = plugin.create().operations;
assert.ok(operation);

async function parse(source: string | Uint8Array, path = 'fixture.bash'): Promise<CodeStructure> {
  const bytes = typeof source === 'string' ? Buffer.from(source) : source;
  const facts = await operation!.execute({
    read: <T>(port: string) => {
      assert.equal(port, 'file');
      return { path, bytes } as T;
    },
  });
  assert.ok(codeStructure.accepts(facts));
  return facts;
}

function recovery(facts: CodeStructure): RecoveryDetails | undefined {
  return (facts as CodeStructure & { [recoveredSyntax]?: RecoveryDetails })[recoveredSyntax];
}

function observations(facts: CodeStructure, check: StructuralCheck) {
  return (facts.observations ?? []).filter(row => row.check === check)
    .map(({ anchor, line, endLine, value }) => [anchor, line, endLine, value]);
}

test('advertises only the two Bash suffixes and the exact official artifact', async () => {
  assert.equal(plugin.id, 'language-bash');
  assert.deepEqual(plugin.tools, { 'tree-sitter-bash': '0.25.1' });
  assert.deepEqual(plugin.languages?.[0]?.include, ['**/*.sh', '**/*.bash']);
  assert.equal(plugin.languages?.[0]?.syntax, undefined);
  assert.equal(hash('sha256', await readFile(bash.asset)), '8292919c88a0f7d3fb31d0cd0253ca5a9531bc1ede82b0537f2c63dd8abe6a7a');
  await assert.rejects(parse('f() { :; }', 'fixture.zsh'), /No grammar for fixture.zsh/);
  await assert.rejects(parse('f() { :; }', '.bashrc'), /No grammar for \.bashrc/);
});

test('counts bodyful functions across brace, keyword and subshell forms', async () => {
  const source = 'first() { :; }\nfunction second { :; }\nfunction third() ( : )\n';
  const facts = await parse(source);
  assert.equal(facts.functions, 3);
  assert.equal(facts.classes, undefined);
  assert.deepEqual(facts.cyclomaticFunctions, [
    { name: 'first', line: 1, column: 1, value: 1 },
    { name: 'second', line: 2, column: 1, value: 1 },
    { name: 'third', line: 3, column: 1, value: 1 },
  ]);
  assert.deepEqual(observations(facts, 'function-parameters'), [
    ['first', 1, 1, 0], ['second', 2, 2, 0], ['third', 3, 3, 0],
  ]);
});

test('counts if alternatives, lexical switch entries, loops, ternaries and short-circuit operators', async () => {
  const facts = await parse(control, 'fixture.sh');
  // Branch points are if, elif, &&, and one non-wildcard case in choose.
  // looping adds three loops, if, ||, and the arithmetic ternary.
  assert.deepEqual(facts.cyclomaticFunctions?.map(({ name, value }) => [name, value]), [
    ['choose', 5], ['looping', 7],
  ]);
  assert.deepEqual(facts.cognitiveFunctions?.map(row => row.value), [6, 8]);
  assert.deepEqual(observations(facts, 'nested-control-flow'), [
    ['choose', 7, 10, 2], ['looping', 16, 16, 2],
  ]);
  assert.deepEqual(observations(facts, 'boolean-logic'), [['choose', 2, 2, 1], ['looping', 19, 19, 1]]);
  assert.deepEqual(observations(facts, 'return-statements'), [['choose', 1, 12, 2], ['looping', 14, 24, 1]]);
});

test('distinguishes an unquoted case wildcard from escaped and quoted star patterns', async () => {
  const facts = await parse('fn() { case "$1" in ("*") :;; (\\*) :;; ([*]) :;; (x|*) :;; esac; }\n');
  assert.equal(facts.cyclomaticFunctions?.[0]?.value, 4);
  assert.equal(facts.cognitiveFunctions?.[0]?.value, 1);
});

test('counts literal return commands without claiming positional arguments as formal parameters', async () => {
  const facts = await parse("say() { printf '%s\\n' return; command return 1; return \"$1\"; }\n");
  assert.deepEqual(observations(facts, 'return-statements'), [['say', 1, 1, 1]]);
  assert.deepEqual(observations(facts, 'function-parameters'), [['say', 1, 1, 0]]);
});

test('keeps the shebang and comments as line facts and counts Unicode columns in original CRLF source', async () => {
  const source = '#!/bin/bash\r\ncafé() { printf "%s" "😀"; naïve() { :; }; }\r\n# comment\r\n';
  const facts = await parse(source);
  assert.equal(facts.lines, 3);
  assert.equal(facts.commentLines, 2);
  assert.deepEqual(facts.codeLines, [2]);
  assert.deepEqual(facts.cyclomaticFunctions, [
    { name: 'café', line: 2, column: 1, value: 1 },
    { name: 'café.naïve', line: 2, column: 27, value: 1 },
  ]);
});

test('pins exact clone spans and normalizes literals and variables while preserving command spelling', async () => {
  const facts = await parse(clones);
  assert.ok(facts.clones);
  assert.equal(facts.clones.scheme, 'bash-tokens/v1');
  assert.deepEqual(facts.clones.candidates.map(({ start, end, line, endLine, nodes, codeLines }) => [
    start, end, line, endLine, nodes, codeLines,
  ]), [[0, 321, 1, 18, 69, 17], [8, 321, 1, 18, 66, 17]]);
  const tokens = [
    '{', 'local amount = 31', "local title = 'first'", "local raw = $'second\\n'", 'local key = " label "',
    'count = 0', 'while (( count < 3 )) ; do', '(( count ++ ))', 'echo " $ title "', 'done',
    'if [[ $ amount -gt 0 ]] ; then', "printf '%s\\n' \" $ title \"", 'else',
    "printf '%s\\n' \" $ key \"", 'fi', 'return 0', '}',
  ].flatMap(line => line.split(' '));
  const original = facts.clones.candidates[1];
  assert.ok(original);
  assert.equal(original.exact, hash('sha256', tokens.map(token => token.length + ':' + token).join(''), 'base64url'));
  const body = async (source: string) => {
    const candidate = (await parse(source)).clones?.candidates[1];
    assert.ok(candidate);
    return candidate;
  };
  const formatted = await body(clones.replace('local amount', 'local   amount').replace('This comment', 'Changed comment'));
  assert.deepEqual([formatted.exact, formatted.similar], [original.exact, original.similar]);
  const renamed = await body(clones.replaceAll('amount', 'size').replaceAll('title', 'name').replaceAll('count', 'index')
    .replace('31', '81').replace("'first'", "'changed'").replace('second', 'different').replace('label', 'text'));
  assert.notEqual(renamed.exact, original.exact);
  assert.equal(renamed.similar, original.similar);
  assert.notEqual((await body(clones.replace('echo "$title"', 'printf "$title"'))).similar, original.similar);
});

test('uses P0 recovery to keep an intact sibling and a physical diagnostic', async () => {
  const facts = await parse('bad() { : && ; }\ngood() { :; }\n');
  assert.equal(facts.functions, 1);
  assert.deepEqual(facts.cyclomaticFunctions, [{ name: 'good', line: 2, column: 1, value: 1 }]);
  assert.deepEqual(recovery(facts), { reason: 'Unexpected syntax', location: 'line 1, column 13', omitted: 1 });
});

test('keeps line facts when extglob damage hides functions entirely and rejects invalid UTF-8', async () => {
  const facts = await parse('bad() { [[ $OSTYPE == *@(bsd|darwin)* ]] || return 1; }\ngood() { :; }\n');
  assert.deepEqual(facts.codeLines, [1, 2]);
  assert.equal(facts.lines, 2);
  for (const field of ['functions', 'cyclomaticFunctions', 'clones'] as const) assert.equal(facts[field], undefined, field);
  assert.deepEqual(recovery(facts), { reason: 'Unexpected syntax', location: 'line 1, column 25', omitted: 0 });
  await assert.rejects(parse(Buffer.from([0xff])), { code: 'ERR_ENCODING_INVALID_ENCODED_DATA' });
});
