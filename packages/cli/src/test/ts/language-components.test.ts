import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeSnapshot } from './helpers/analysis.js';
import type { CodeStructure } from '@repometry/core/internal/model/code-structure.js';
import { workingSnapshot } from '@repometry/core/internal/model/snapshot.js';
import { babelProvider } from '@repometry/language-javascript/internal/bundled.js';
import { inspectionDetails } from '@repometry/report/internal/json/projections/inspection-details.js';

const operation = babelProvider.operations[0]!;
const parse = async (path: string, text: string) =>
  await operation.execute({ read: () => ({ path, bytes: Buffer.from(text) }) } as never) as CodeStructure;
const located = (facts: CodeStructure) => facts.cyclomaticFunctions?.map(({ line, name, value }) => [line, name, value]);

test('TypeScript supports legacy parameter decorators and auto-accessors', async () => {
  const script = [
    '@Controller()',
    'class Example {',
    '  @Field() accessor value = 0;',
    '  getValue(@Param() value: number) { return value; }',
    '}',
  ];
  const facts = await parse('controller.ts', script.join('\n'));
  assert.equal(facts.classes, 1);
  assert.deepEqual(located(facts), [[4, 'Example.getValue', 1]]);

  const vue = await parse('Controller.vue', ['<script setup lang="ts">', ...script, '</script>'].join('\n'));
  assert.deepEqual(located(vue), [[5, 'Example.getValue', 1]]);
});

test('TypeScript retries modern decorators after export', async () => {
  const script = ['export @sealed class Example {', '  accessor value = 0;', '  getValue() { return this.value; }', '}'];
  const facts = await parse('module.ts', script.join('\n'));
  assert.equal(facts.classes, 1);
  assert.deepEqual(located(facts), [[3, 'Example.getValue', 1]]);

  const svelte = await parse('Module.svelte', ['<script module lang="ts">', ...script, '</script>'].join('\n'));
  assert.deepEqual(located(svelte), [[4, 'Example.getValue', 1]]);
});

test('invalid TypeScript reports the first parser error and leaves the inspection partial', async () => {
  const path = 'broken.ts';
  const text = 'class Example {\n  getValue(@Param() value: ) {}\n}\n';
  await assert.rejects(parse(path, text),
    error => error instanceof SyntaxError && /Unexpected token \(2:27\)$/.test(error.message));
  const report = await analyzeSnapshot({ snapshot: workingSnapshot([{ path, bytes: Buffer.from(text) }]), excludedOutput: null });
  assert.equal(report.status, 'partial');
  assert.ok(report.diagnostics.some(row => row.path === path && row.operation === 'babel-syntax/parse'
    && /Unexpected token \(2:27\)$/.test(row.message)));
});

const setupComponent = [
  '<template>',
  '  <!-- greeting -->',
  '  <div :class="{ active }">{{ label(name) }}</div>',
  '</template>',
  '',
  '<script setup lang="ts">',
  '// Helpers for the label',
  'const props = defineProps<{ name: string }>();',
  'function label(name: string): string {',
  "  if (name) return 'Hello ' + name;",
  "  return 'Hello';",
  '}',
  'const shout = (text: string) => text.toUpperCase();',
  '</script>',
  '',
  '<style scoped>',
  '/* layout */',
  '.active { color: red; }',
  '</style>',
  '',
];

test('Babel provides Vue and Svelte with the core file types and claims their extensions', () => {
  assert.deepEqual(babelProvider.providesLanguages.map(({ id, label, color, extensions }) => ({ id, label, color, extensions })).slice(2), [
    { id: 'vue', label: 'Vue', color: '#41b883', extensions: ['.vue'] },
    { id: 'svelte', label: 'Svelte', color: '#ff3e00', extensions: ['.svelte'] },
  ]);
  assert.ok(babelProvider.claims.extensions.includes('.vue') && babelProvider.claims.extensions.includes('.svelte'));
  assert.deepEqual(babelProvider.claims.languages, ['javascript', 'typescript', 'vue', 'svelte']);
});

test('a Vue script setup block is measured at the lines of the component', async () => {
  for (const separator of ['\n', '\r\n']) {
    const facts = await parse('App.vue', setupComponent.join(separator));
    assert.equal(facts.lines, 19);
    assert.equal(facts.functions, 2);
    assert.deepEqual(located(facts), [[9, 'label', 2], [13, 'shout', 1]]);
    assert.deepEqual(facts.cyclomaticFunctions?.map(({ column }) => column), [1, 15]);
    assert.deepEqual(facts.cognitiveFunctions?.map(({ line, value }) => [line, value]), [[9, 1], [13, 0]]);
    assert.equal(facts.cognitiveComplexity, 1);
    assert.deepEqual(facts.functionBodies, [[10, 11], [13, 13]]);
    assert.deepEqual(facts.clones?.codeLines, [8, 9, 10, 11, 12, 13]);
    assert.equal(facts.commentLines, 1);
  }
});

test('a Vue script and script setup parse separately, so both may import the same name', async () => {
  const facts = await parse('Counter.vue', [
    '<script>',
    "import { ref } from 'vue';",
    "export default { name: 'Counter', created() { return ref(0); } };",
    '</script>',
    '<script setup>',
    "import { ref } from 'vue';",
    'const count = ref(0);',
    'function increment() { if (count.value < 9) count.value++; }',
    '</script>',
    '<template><button @click="increment">{{ count }}</button></template>',
    '',
  ].join('\n'));
  assert.equal(facts.functions, 2);
  assert.deepEqual(located(facts), [[3, 'created', 1], [8, 'increment', 2]]);
  assert.deepEqual(facts.clones?.codeLines, [2, 3, 6, 7, 8]);
});

test('a Svelte module script and instance script each choose their own language', async () => {
  const facts = await parse('Counter.svelte', [
    '<script context="module" lang="ts">',
    '  export function format(value: number): string {',
    "    return value > 9 ? String(value) : '0' + value;",
    '  }',
    '</script>',
    '',
    '<script>',
    '  export let value = 0;',
    '  let doubled;',
    '  $: doubled = value * 2;',
    '  function reset() { value = 0; }',
    '</script>',
    '',
    '<svelte:head><script>window.track = function track() {}</script></svelte:head>',
    '<button on:click={() => reset()} title="{value > 1 ? "many" : "one"}">{format(doubled)}</button>',
    '',
  ].join('\n'));
  assert.equal(facts.lines, 15);
  assert.equal(facts.functions, 2);
  assert.deepEqual(located(facts), [[2, 'format', 2], [11, 'reset', 1]]);
  assert.deepEqual(facts.clones?.codeLines, [2, 3, 4, 8, 9, 10, 11]);
});

test('script markers in comments, attributes, interpolations and custom blocks open and close nothing', async () => {
  const vue = await parse('Tricky.vue', [
    '<!-- <script>function ghost() {}</script> -->',
    '<template>',
    '  <p title="</script>">{{ `</script>` + "<script>" }}</p>',
    '  <!-- </script> <script>function hidden() {}</script> -->',
    '  <template v-if="ok"><span>nested</span><br><input /></template>',
    '</template>',
    '<i18n>{ "close": "</template>" }</i18n>',
    '<script>',
    "export function real() { return '<template>'; }",
    '</script>',
    '',
  ].join('\n'));
  assert.deepEqual(located(vue), [[9, 'real', 1]]);
  const svelte = await parse('Tricky.svelte', [
    '<!-- <script>function ghost() {}</script> -->',
    '<p data-a="</script>">{"</script><script>"}</p>',
    '<script>',
    '  function real() {}',
    '</script>',
    '',
  ].join('\n'));
  assert.deepEqual(located(svelte), [[4, 'real', 1]]);
});

test('comments inside Svelte expressions hide quotes and braces', async () => {
  const facts = await parse('Settings.svelte', [
    '<form',
    '  use:enhance={() => {',
    "    return ({ update }) => {",
    "      // don't clear the form {",
    "      /* keep it } */ update({ reset: false });",
    '    };',
    '  }}',
    '>',
    '</form>',
    '<script>',
    '  function real() {}',
    '</script>',
    '',
  ].join('\n'));
  assert.deepEqual(located(facts), [[11, 'real', 1]]);
});

const closingScript = '\n<script>\n  function real() {}\n</script>\n';

test('Svelte expressions read divisions, template literals with nested expressions and escaped quotes up to their closing brace', async () => {
  for (const markup of [
    '<p title={a / b} data={ x /2 }>{"</script><script>"}</p>',
    '<p>{`a ${ {b: "}"}.b } ${`${1}`} }`}</p><i>{ "</script>" }</i>',
    '<p>{ "a\\"}" }</p>', '<p>{ "\\"" }</p>', '<p>{ a // x }\n}</p>',
  ]) assert.deepEqual(located(await parse('Expressions.svelte', markup + closingScript)), [[markup.split('\n').length + 2, 'real', 1]], markup);
});

test('a Svelte expression, string, template or comment left open is a syntax error at the position it opens', async () => {
  for (const [markup, message] of [
    ['<p>{ "open }</p>', /A string is not closed \(1:5\)/], ["<p>{ 'open }</p>", /A string is not closed \(1:5\)/],
    ['<p>{ `open }</p>', /A template literal is not closed \(1:5\)/], ['<p>{ `a ${ 1 }</p>', /A template literal is not closed \(1:5\)/],
    ['<p>{ a + b </p>', /An expression is not closed \(1:3\)/], ['<p>{ a /* x </p>', /A comment is not closed \(1:7\)/],
    ['<p>{ a }</p>\n<p>{ a // x }</p>', /An expression is not closed \(2:3\)/],
  ] as const) {
    await assert.rejects(parse('Open.svelte', markup + closingScript), error => error instanceof SyntaxError && message.test(error.message), markup);
  }
});

test('a component without a script has no functions and no code lines', async () => {
  for (const [path, text] of [
    ['Static.vue', '<template>\n  <div>static</div>\n</template>\n<style>.a { color: red; }</style>\n'],
    ['Static.svelte', '<h1>Hello</h1>\n<!-- note -->\n<style>h1 { color: red; }</style>\n'],
  ] as const) {
    const facts = await parse(path, text);
    assert.equal(facts.lines, path.endsWith('.vue') ? 4 : 3, path);
    assert.equal(facts.functions, 0, path);
    assert.equal(facts.commentLines, 0, path);
    assert.deepEqual(facts.clones?.codeLines, [], path);
  }
});

test('a broken script or an unreadable component is a syntax error at the line of the component', async () => {
  await assert.rejects(parse('Broken.vue', '<template><div /></template>\n<script setup lang="ts">\nconst ok = 1;\nconst = ;\n</script>\n'),
    error => error instanceof SyntaxError && /\(4:6\)/.test(error.message));
  await assert.rejects(parse('Open.vue', '<template><div /></template>\n<script>\nconst ok = 1;\n'), SyntaxError);
  await assert.rejects(parse('Open.svelte', '<!-- <script>\n'), SyntaxError);
  await assert.rejects(parse('Open.vue', '<template><div>\n<script>const a = 1;</script>\n'), SyntaxError);
});

test('components reach the analysed report, and a broken one is a diagnostic', async () => {
  const snapshot = workingSnapshot([
    { path: 'src/App.vue', bytes: Buffer.from(setupComponent.join('\n')) },
    { path: 'src/Broken.svelte', bytes: Buffer.from('<script>\nconst = ;\n</script>\n') },
  ]);
  const report = await analyzeSnapshot({ snapshot, excludedOutput: null });
  assert.equal(report.status, 'partial');
  assert.ok(report.diagnostics.some(({ path, operation }) => path === 'src/Broken.svelte' && operation === 'babel-syntax/parse'));
  assert.deepEqual([...new Set(report.diagnostics.map(({ path }) => path))], ['src/Broken.svelte']);
  const details = inspectionDetails(report);
  assert.deepEqual(details.functions.filter(row => row.path === 'src/App.vue').map(({ name, line }) => [name, line]),
    [['label', 9], ['shout', 13]]);
});
