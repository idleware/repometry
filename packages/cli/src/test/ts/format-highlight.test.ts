import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileTypes } from '@repometry/report/internal/json/projections/file-types.js';
import { isLanguageSyntax } from '@repometry/core/internal/model/language.js';
import python from '@repometry/language-python';
import ruby from '@repometry/language-ruby';
import { babelProvider } from '@repometry/language-javascript/internal/bundled.js';
import { defaultLanguages } from '../../main/ts/compose/languages.js';
import { useLanguages } from '@repometry/report/internal/html/app/viewer-languages.js';
import { sourceTokenizer } from '@repometry/report/internal/html/app/viewer-highlight.js';
import { tokenizer } from '@repometry/report/internal/html/app/viewer-tokenizer.js';

type Runs = readonly (readonly [string, string])[];
const kinds = (runs: Runs, kind: string) => runs.filter(([run]) => run === kind).map(([, value]) => value);
const text = (runs: Runs) => runs.map(([, value]) => value).join('');
const jsSyntax = babelProvider.providesLanguages[0]!.syntax!;

/** A tokenizer for one file of the given language, as the viewer chooses it. */
function scanner(path: string, id: string, others: readonly { id: string; syntax?: object }[] = []) {
  useLanguages({ languages: [{ id, analysed: false }, ...others.map(other => ({ ...other, analysed: true }))],
    files: [{ path, language: 0, lines: null, functions: null, complexity: null, lineCoverage: null, diagnosticCount: 0 }] } as never);
  const tokenize = sourceTokenizer(path);
  return (line: string) => {
    const runs = tokenize(line);
    assert.equal(text(runs), line);
    return runs;
  };
}

test('JSON: member names apart from string values, numbers and literals, with JSONC comments', () => {
  const scan = scanner('package.json', 'json');
  const runs = scan('{"name": "x", "n" : -2.5e3, "ok": [true, false, null], "s": "a\\"b:"}');
  assert.deepEqual(kinds(runs, 'p'), ['"name"', '"n"', '"ok"', '"s"']);
  assert.deepEqual(kinds(runs, 's'), ['"x"', '"a\\"b:"']);
  assert.deepEqual(kinds(runs, 'n'), ['-2.5e3']);
  assert.deepEqual(kinds(runs, 'k'), ['true', 'false', 'null']);
  assert.deepEqual(kinds(scan('  "list": ["a", "b"], // note'), 'c'), ['// note']);
  assert.deepEqual(kinds(scan('/* open "x": 1'), 'c'), ['/* open "x": 1']);
  const after = scan('still */ "key": "https://example.org/*"');
  assert.deepEqual(kinds(after, 'c'), ['still */']);
  assert.deepEqual(kinds(after, 'p'), ['"key"']);
  assert.deepEqual(kinds(after, 's'), ['"https://example.org/*"']);
});

test('YAML: keys of every form, values, comments and anchors', () => {
  const scan = scanner('ci.yml', 'yaml');
  const named = scan('name: my app # comment');
  assert.deepEqual(kinds(named, 'p'), ['name']);
  assert.deepEqual(kinds(named, 'c'), ['# comment']);
  assert.deepEqual(kinds(scan('- key: value'), 'p'), ['key']);
  assert.deepEqual(kinds(scan('  - - nested: 1'), 'p'), ['nested']);
  const words = scan('multi word key: 12');
  assert.deepEqual(kinds(words, 'p'), ['multi word key']);
  assert.deepEqual(kinds(words, 'n'), ['12']);
  const url = scan('url: http://x:80/a');
  assert.deepEqual(kinds(url, 'p'), ['url']);
  assert.deepEqual(kinds(url, ''), [': http://x:80/a']);
  assert.deepEqual(kinds(scan('title: a#b'), 'c'), []);
  assert.deepEqual(kinds(scan('# a: b'), 'c'), ['# a: b']);
  const quoted = scan('"quoted key": \'it\'\'s\'');
  assert.deepEqual(kinds(quoted, 'p'), ['"quoted key"']);
  assert.deepEqual(kinds(quoted, 's'), ["'it''s'"]);
  assert.deepEqual(kinds(scan('base: &base'), 'k'), ['&base']);
  const merge = scan('<<: *base');
  assert.deepEqual(kinds(merge, 'p'), ['<<']);
  assert.deepEqual(kinds(merge, 'k'), ['*base']);
  const tagged = scan('count: !!int 1');
  assert.deepEqual(kinds(tagged, 'k'), ['!!int']);
  assert.deepEqual(kinds(tagged, 'n'), ['1']);
  assert.deepEqual(kinds(scan('enabled: true'), 'k'), ['true']);
  assert.deepEqual(kinds(scan('none: ~'), 'k'), ['~']);
  assert.deepEqual(kinds(scan('version: 1.2.3'), 'n'), []);
  assert.deepEqual(kinds(scan('truthy: true story'), 'k'), []);
  const flow = scan('resolution: {integrity: sha512-x, tarball: "a"}');
  assert.deepEqual(kinds(flow, 'p'), ['resolution', 'integrity', 'tarball']);
  assert.deepEqual(kinds(flow, 's'), ['"a"']);
  assert.deepEqual(kinds(scan('---'), 'k'), ['---']);
});

test('YAML: block scalar bodies stay strings until the indentation returns', () => {
  const scan = scanner('workflow.yaml', 'yaml');
  assert.deepEqual(kinds(scan('script: |'), 'p'), ['script']);
  const body = scan('  echo "#1": x # not a comment');
  assert.deepEqual(kinds(body, 's'), ['echo "#1": x # not a comment']);
  assert.deepEqual(kinds(body, 'p'), []);
  scan('');
  assert.deepEqual(kinds(scan('  - more: text'), 'p'), []);
  const next = scan('next: 2');
  assert.deepEqual(kinds(next, 'p'), ['next']);
  assert.deepEqual(kinds(next, 'n'), ['2']);
  scan('steps:');
  assert.deepEqual(kinds(scan('  - run: >-'), 'p'), ['run']);
  assert.deepEqual(kinds(scan('      a: b'), 's'), ['a: b']);
  assert.deepEqual(kinds(scan('    other: c'), 'p'), ['other']);
});

test('YAML: a quoted scalar that runs over several lines stays a string until its closing quote, then the line goes on as YAML', () => {
  const scan = scanner('multi.yaml', 'yaml');
  const open = scan('message: "first: line');
  assert.deepEqual(kinds(open, 'p'), ['message']);
  assert.deepEqual(kinds(open, 's'), ['"first: line']);
  const middle = scan('  key: value # not a comment \\" still inside');
  assert.deepEqual(kinds(middle, 's'), [middle.map(([, value]) => value).join('')]);
  assert.deepEqual(kinds(middle, 'p'), []);
  const close = scan('  end" # real comment');
  assert.deepEqual(kinds(close, 's'), ['  end"']);
  assert.deepEqual(kinds(close, 'c'), ['# real comment']);
  assert.deepEqual(kinds(scan('next: 1'), 'p'), ['next']);
  assert.deepEqual(kinds(scan('other: 2'), 'p'), ['other']);
});

test('YAML: a single-quoted scalar over several lines treats a doubled quote as text and ends at the next single quote', () => {
  const scan = scanner('single.yaml', 'yaml');
  assert.deepEqual(kinds(scan("note: 'it"), 's'), ["'it"]);
  assert.deepEqual(kinds(scan("  isn''t: still text"), 's'), ["  isn''t: still text"]);
  const close = scan("  done' # ok");
  assert.deepEqual(kinds(close, 's'), ["  done'"]);
  assert.deepEqual(kinds(close, 'c'), ['# ok']);
  assert.deepEqual(kinds(scan('after: x'), 'p'), ['after']);
});

test('TOML: table headers, bare, quoted and dotted keys, strings, dates and literals', () => {
  const scan = scanner('Cargo.toml', 'toml');
  assert.deepEqual(kinds(scan('[package]'), 'k'), ['[package]']);
  assert.deepEqual(kinds(scan('[[bin]] # first'), 'k'), ['[[bin]]']);
  const plain = scan('name = "repometry" # c');
  assert.deepEqual(kinds(plain, 'p'), ['name']);
  assert.deepEqual(kinds(plain, 's'), ['"repometry"']);
  assert.deepEqual(kinds(plain, 'c'), ['# c']);
  const dotted = scan('a.b."c d" = 1_000');
  assert.deepEqual(kinds(dotted, 'p'), ['a', 'b', '"c d"']);
  assert.deepEqual(kinds(dotted, 'n'), ['1_000']);
  assert.deepEqual(kinds(scan("path = 'C:\\temp\\' # literal"), 'c'), ['# literal']);
  assert.deepEqual(kinds(scan('date = 1979-05-27T07:32:00Z'), 'n'), ['1979-05-27T07:32:00Z']);
  assert.deepEqual(kinds(scan('flag = true'), 'k'), ['true']);
  assert.deepEqual(kinds(scan('inline = { x = 1, y = "z" }'), 'p'), ['inline', 'x', 'y']);
  assert.deepEqual(kinds(scan('body = """'), 's'), ['"""']);
  assert.deepEqual(kinds(scan('text # body = 1'), 's'), ['text # body = 1']);
  const closed = scan('""" # end');
  assert.deepEqual(kinds(closed, 's'), ['"""']);
  assert.deepEqual(kinds(closed, 'c'), ['# end']);
});

test('Markdown: headings, fenced blocks across lines, code spans, links, comments and front matter', () => {
  const scan = scanner('README.md', 'markdown');
  assert.deepEqual(kinds(scan('---'), 'k'), ['---']);
  assert.deepEqual(kinds(scan('title: Hello # note'), 'p'), ['title']);
  assert.deepEqual(kinds(scan('---'), 'k'), ['---']);
  assert.deepEqual(kinds(scan('# Heading'), 'k'), ['# Heading']);
  assert.deepEqual(kinds(scan('title: not yaml'), 'p'), []);
  const inline = scan('Use `npm test` and [docs](https://x.y/z) or ![logo](logo.svg "Logo").');
  assert.deepEqual(kinds(inline, 's'), ['`npm test`']);
  assert.deepEqual(kinds(inline, 'p'), ['https://x.y/z', 'logo.svg']);
  assert.deepEqual(kinds(scan('```js'), 's'), ['```js']);
  assert.deepEqual(kinds(scan('# not a heading'), 's'), ['# not a heading']);
  assert.deepEqual(kinds(scan('````'), 's'), ['````']);
  assert.deepEqual(kinds(scan('## After'), 'k'), ['## After']);
  assert.deepEqual(kinds(scan('<!-- hidden'), 'c'), ['<!-- hidden']);
  const closed = scan('note --> text `x`');
  assert.deepEqual(kinds(closed, 'c'), ['note -->']);
  assert.deepEqual(kinds(closed, 's'), ['`x`']);
  assert.deepEqual(kinds(scan('---'), 'k'), []);
});

test('HTML: tags, attributes, entities, comments and embedded script and style bodies', () => {
  const others = [{ id: 'javascript', syntax: jsSyntax }, { id: 'typescript', syntax: jsSyntax },
    { id: 'css', syntax: fileTypes.find(type => type.id === 'css')!.syntax! }];
  const scan = scanner('index.html', 'html', others);
  const tag = scan('<a href="/x" class=main data-on>Tom &amp; Jerry</a>');
  assert.deepEqual(kinds(tag, 'k'), ['a', 'a']);
  assert.deepEqual(kinds(tag, 'p'), ['href', 'class', 'data-on']);
  assert.deepEqual(kinds(tag, 's'), ['"/x"', 'main']);
  assert.deepEqual(kinds(tag, 'n'), ['&amp;']);
  assert.deepEqual(kinds(scan('<!-- note <b>'), 'c'), ['<!-- note <b>']);
  const after = scan('--> <p');
  assert.deepEqual(kinds(after, 'c'), ['-->']);
  assert.deepEqual(kinds(after, 'k'), ['p']);
  assert.deepEqual(kinds(scan('  title="x">'), 'p'), ['title']);
  assert.deepEqual(kinds(scan('<script type="module">'), 'k'), ['script']);
  const code = scan('const a = "<b>"; // c');
  assert.deepEqual(kinds(code, 'k'), ['const']);
  assert.deepEqual(kinds(code, 's'), ['"<b>"']);
  const closing = scan('a = 1 </script><style>');
  assert.deepEqual(kinds(closing, 'k'), ['script', 'style']);
  assert.deepEqual(kinds(scan('.a { content: "x" }'), 's'), ['"x"']);
  assert.deepEqual(kinds(scan('</style>'), 'k'), ['style']);

  const vue = scanner('App.vue', 'vue', others);
  assert.deepEqual(kinds(vue('<script setup lang="ts">'), 'p'), ['setup', 'lang']);
  assert.deepEqual(kinds(vue('let x: number = 1'), 'k'), ['let']);

  const plain = scanner('page.svelte', 'svelte');
  plain('<script>');
  assert.deepEqual(plain('const a = 1'), [['', 'const a = 1']]);
  assert.deepEqual(kinds(plain('</script>'), 'k'), ['script']);
});

test('shell scanners: zsh, rc files and scripts by language, fish with its own keywords', () => {
  for (const path of ['init.zsh', '.bashrc', '.bash_profile', 'bin/run.sh']) {
    const runs = scanner(path, 'shell')('if test -f "a #1"; then # c');
    assert.deepEqual(kinds(runs, 'k'), ['if', 'then'], path);
    assert.deepEqual(kinds(runs, 'c'), ['# c'], path);
  }
  const fish = scanner('config.fish', 'shell');
  const runs = fish('function greet; if true; echo "x"; else; begin; end; end # c');
  assert.deepEqual(kinds(runs, 'k'), ['function', 'if', 'else', 'begin', 'end', 'end']);
  assert.deepEqual(kinds(runs, 's'), ['"x"']);
  assert.deepEqual(kinds(runs, 'c'), ['# c']);
  assert.deepEqual(kinds(fish('then fi done esac'), 'k'), []);
});

test('YAML: a plain scalar ending in whitespace other than a space or tab ends the line instead of hanging', () => {
  const scan = scanner('values.yml', 'yaml');
  // No-break space, form feed and byte order mark: trimmed off the scalar, then taken as plain text.
  assert.deepEqual(scan('a: 1 '), [['p', 'a'], ['', ': '], ['n', '1'], ['', ' ']]);
  assert.deepEqual(scan('a: x\f'), [['p', 'a'], ['', ': x\f']]);
  assert.deepEqual(scan('a: true﻿'), [['p', 'a'], ['', ': '], ['k', 'true'], ['', '﻿']]);
  assert.deepEqual(scan('c: [true\f, x ]'), [['p', 'c'], ['', ': ['], ['k', 'true'], ['', '\f, x ]']]);
  assert.deepEqual(scan('d: {k: 2﻿}'), [['p', 'd'], ['', ': {'], ['p', 'k'], ['', ': '], ['n', '2'], ['', '﻿}']]);
  for (const blank of [' ', '\f', '﻿']) assert.deepEqual(scan(`b: ${blank}`), [['p', 'b'], ['', `: ${blank}`]]);
});

test('fish: a dollar before a quote is plain, and the quote opens a string', () => {
  const fish = scanner('config.fish', 'shell');
  assert.deepEqual(fish('echo $\'a\' $"b $c" $'), [['', 'echo $'], ['s', "'a'"], ['', ' $'], ['s', '"b $c"'], ['', ' $']]);
  assert.deepEqual(fish("set x $'"), [['', 'set x $'], ['s', "'"]]);
  // Bash and zsh read $'…' and $"…" as strings of their own.
  assert.deepEqual(scanner('run.sh', 'shell')('echo $\'a\' $"b"'), [['', 'echo '], ['s', "$'a'"], ['', ' '], ['s', '$"b"']]);
});

test('lockfiles are coloured by the format their exact name says, the others stay plain', () => {
  assert.deepEqual(kinds(scanner('package-lock.json', 'lockfile')('  "lockfileVersion": 3,'), 'p'), ['"lockfileVersion"']);
  assert.deepEqual(kinds(scanner('a/bun.lock', 'lockfile')('  "workspaces": { // c'), 'p'), ['"workspaces"']);
  assert.deepEqual(kinds(scanner('composer.lock', 'lockfile')('"hash": "x"'), 'p'), ['"hash"']);
  assert.deepEqual(kinds(scanner('pnpm-lock.yaml', 'lockfile')("lockfileVersion: '9.0'"), 'p'), ['lockfileVersion']);
  assert.deepEqual(kinds(scanner('Cargo.lock', 'lockfile')('[[package]]'), 'k'), ['[[package]]']);
  assert.deepEqual(kinds(scanner('uv.lock', 'lockfile')('name = "x"'), 'p'), ['name']);
  for (const path of ['yarn.lock', 'Gemfile.lock', 'go.sum', 'bun.lockb', 'package.json']) {
    assert.deepEqual(scanner(path, 'lockfile')('"a": 1 # b'), [['', '"a": 1 # b']], path);
  }
});

test('a declared syntax still wins over the viewer scanner for its format', () => {
  const declared = { keywords: ['name'] };
  useLanguages({ languages: [{ id: 'yaml', analysed: true, syntax: declared }],
    files: [{ path: 'a.yml', language: 0 }] } as never);
  assert.deepEqual(sourceTokenizer('a.yml')('name: x'), [['k', 'name'], ['', ': x']]);
});

test('the generated fallback preserves syntax for languages with no installed parser', () => {
  assert.deepEqual(defaultLanguages.syntax('python'), python.languages?.[0]?.syntax);
  assert.deepEqual(kinds(tokenizer(defaultLanguages.syntax('python'))('def f(): return None'), 'k'), ['def', 'return', 'None']);
  assert.deepEqual(defaultLanguages.syntax('ruby'), ruby.languages?.[0]?.syntax);
  for (const id of ['javascript', 'typescript', 'go', 'rust', 'java', 'kotlin', 'csharp', 'dart', 'swift', 'scala',
    'elixir', 'r', 'zig', 'hcl', 'lua', 'ruby', 'php', 'perl', 'ocaml', 'batch', 'scss', 'less', 'css', 'c', 'cpp']) {
    assert.ok(isLanguageSyntax(defaultLanguages.syntax(id)), id);
  }
  for (const id of ['json', 'toml', 'yaml', 'markdown', 'html', 'vue', 'svelte', 'shell', 'text', 'go-checksums', 'lockfile']) {
    assert.equal(defaultLanguages.syntax(id), undefined, id);
  }
  assert.deepEqual(fileTypes.find(type => type.id === 'lua'), { id: 'lua', label: 'Lua', color: '#000080', extensions: ['.lua'],
    syntax: defaultLanguages.syntax('lua') });
});

test('Ruby, PHP, Perl, OCaml, Batch, SCSS and Less colour their basic forms', () => {
  const cases: readonly [string, string, readonly string[], readonly string[], readonly string[]][] = [
    ['ruby', 'def go = nil # note "x"', ['def', 'nil'], [], ['# note "x"']],
    ['php', '<?php function f() { return "a"; } // c', ['function', 'return'], ['"a"'], ['// c']],
    ['perl', 'my $x = "y"; # c', ['my'], ['"y"'], ['# c']],
    ['ocaml', 'let rec f x = "s" (* c *)', ['let', 'rec'], ['"s"'], ['(*', ' c *)']],
    ['batch', 'if exist "a b" goto end', ['if', 'exist', 'goto'], ['"a b"'], []],
    ['scss', '@if $a { b: "c" } // d', [], ['"c"'], ['// d']],
    ['less', '.a { b: "c"; } // d', [], ['"c"'], ['// d']],
  ];
  for (const [id, line, keywords, strings, comments] of cases) {
    const runs = tokenizer(defaultLanguages.syntax(id))(line);
    assert.deepEqual(kinds(runs, 'k'), keywords, id);
    assert.deepEqual(kinds(runs, 's'), strings, id);
    assert.deepEqual(kinds(runs, 'c'), comments, id);
  }
  const batch = tokenizer(defaultLanguages.syntax('batch'));
  assert.deepEqual(kinds(batch(':: a "note"'), 'c'), [':: a "note"']);
  assert.deepEqual(kinds(batch('REM note & SET REMOTE=1'), 'k'), ['REM', 'SET']);
});

test('Markdown: a backtick run without a closing run of the same length stays plain', () => {
  const scan = scanner('README.md', 'markdown');
  assert.deepEqual(scan('open `never closed'), [['', 'open `never closed']]);
  // A run of another length does not close it: the single backtick stays plain and the double run is a span of its own.
  assert.deepEqual(scan('a `b ``c`` d'), [['', 'a `b '], ['s', '``c``'], ['', ' d']]);
  assert.deepEqual(kinds(scan('a ``b`` and `c` ``d'), 's'), ['``b``', '`c`']);
});

test('Markdown: a link reference definition colours its target and a bracketed autolink its address', () => {
  const scan = scanner('README.md', 'markdown');
  assert.deepEqual(scan('[docs]: https://x.y/z "Title"'), [['', '[docs]: '], ['p', 'https://x.y/z'], ['', ' "Title"']]);
  assert.deepEqual(scan('  [a b]: <my url> rest'), [['', '  [a b]: '], ['p', '<my url>'], ['', ' rest']]);
  assert.deepEqual(scan('see <https://x.y/z?a=1> and <mailto:a@b.c>.'),
    [['', 'see <'], ['p', 'https://x.y/z?a=1'], ['', '> and <'], ['p', 'mailto:a@b.c'], ['', '>.']]);
  // A tag, a bare scheme without an address and a space inside the brackets are not autolinks.
  assert.deepEqual(kinds(scan('<b> <a:> <http://x y>'), 'p'), []);
});

test('HTML: a lone ampersand or angle bracket in text is plain and does not open a tag or entity', () => {
  const scan = scanner('index.html', 'html');
  assert.deepEqual(scan('a < b && c & d <3 &#; &x'), [['', 'a < b && c & d <3 &#; &x']]);
  const mixed = scan('1 < 2 <b>x</b> &lt; 3');
  assert.deepEqual(kinds(mixed, 'k'), ['b', 'b']);
  assert.deepEqual(kinds(mixed, 'n'), ['&lt;']);
});

test('Svelte: a braced attribute expression stays plain to its matching brace, nested or left open', () => {
  const scan = scanner('Button.svelte', 'svelte');
  const nested = scan('<button on:click={() => { go({ a: "x" }); }} disabled class="b">');
  assert.deepEqual(kinds(nested, 'p'), ['on:click', 'disabled', 'class']);
  assert.deepEqual(kinds(nested, 's'), ['"b"']);
  assert.ok(nested.some(([kind, value]) => kind === '' && value.includes('go({ a: "x" });')));
  // Without a closing brace the expression takes the rest of the line, and the next line starts in the tag again.
  assert.deepEqual(kinds(scan('<a href={open "x"'), 's'), []);
  assert.deepEqual(kinds(scan('  title="t">'), 'p'), ['title']);
});
