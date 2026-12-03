import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bundledPlugin } from '@repometry/core/internal/engine/plugin-manifest.js';
import c from '@repometry/language-c';
import cpp from '@repometry/language-cpp';
import csharp from '@repometry/language-csharp';
import dart from '@repometry/language-dart';
import elixir from '@repometry/language-elixir';
import { go } from '@repometry/language-go';
import r from '@repometry/language-r';
import kotlin from '@repometry/language-kotlin';
import rust from '@repometry/language-rust';
import scala from '@repometry/language-scala';
import swift from '@repometry/language-swift';
import zig from '@repometry/language-zig';
import { python } from '@repometry/language-python';
import { bundledLanguages } from './helpers/wasm-plugin.js';
import { languageRegistry } from '../../main/ts/compose/languages.js';
import { babelProvider } from '@repometry/language-javascript';
import { languageIdOf, syntaxOf, useLanguages } from '@repometry/report/internal/html/app/viewer-languages.js';
import { sourceTokenizer, tokenizer } from '@repometry/report/internal/html/app/viewer-tokenizer.js';
import type { LanguageSyntax } from '@repometry/report/internal/json/wire/file-metrics-model.js';

const jsSyntax = babelProvider.providesLanguages[0]!.syntax;
const [goSyntax, pythonSyntax] = [go.language.syntax!, python.language.syntax!];

const kinds = (runs: readonly (readonly [string, string])[], kind: string) => runs.filter(([run]) => run === kind).map(([, value]) => value);

test('a regular expression with a slash in its class and quotes inside stays one run', () => {
  const tokenize = tokenizer(jsSyntax);
  const runs = tokenize(String.raw`export const importRe =         /((\.{3}|\s|[!%&(*+,/:;<=>?[^{|}~-]|^)import\s?\(?\s?|\sfrom)\s?$/`);
  assert.deepEqual(kinds(runs, 's'), [String.raw`/((\.{3}|\s|[!%&(*+,/:;<=>?[^{|}~-]|^)import\s?\(?\s?|\sfrom)\s?$/`]);
  // The next line starts clean.
  assert.deepEqual(kinds(tokenize('const isDep = (v: string) => !!v'), 'k'), ['const']);
});

test('an escaped backtick does not close a template literal', () => {
  const tokenize = tokenizer(jsSyntax);
  const runs = tokenize("const isQ = (v: string) => `\"'\\``.includes(v)");
  assert.deepEqual(kinds(runs, 's'), ['`', "\"'\\``"]);
  // Nothing is left open: the function after it is plain code.
  const after = tokenize('const extract = (readable: TPseudoReadable, _opts?: TOpts): TCodeRef[] => {');
  assert.deepEqual(kinds(after, 's'), []);
  assert.deepEqual(kinds(after, 'k'), ['const']);
});

test('a slash after a value divides, and comments and strings keep their colour', () => {
  const tokenize = tokenizer(jsSyntax);
  assert.deepEqual(kinds(tokenize('const half = total / 2 / (count) / list[0]'), 's'), []);
  const runs = tokenize("const re = /a\\/b/g // note 'quoted'");
  assert.deepEqual(kinds(runs, 's'), ['/a\\/b/g']);
  assert.deepEqual(kinds(runs, 'c'), ["// note 'quoted'"]);
  const block = tokenizer(jsSyntax);
  assert.deepEqual(kinds(block('x /* open'), 'c'), ['/*', ' open']);
  assert.deepEqual(kinds(block('still */ y'), 'c'), ['still */']);
});

test('a language with no syntax comes back as plain text', () => {
  assert.deepEqual(tokenizer(undefined)('`code` and "quotes"'), [['', '`code` and "quotes"']]);
});

test('Go: strings, runes, raw strings across lines, block comments and keywords', () => {
  const tokenize = tokenizer(goSyntax);
  const runs = tokenize(String.raw`x := "a\"b" // c`);
  assert.deepEqual(kinds(runs, 's'), [String.raw`"a\"b"`]);
  assert.deepEqual(kinds(runs, 'c'), ['// c']);
  assert.deepEqual(kinds(tokenize("r := '\\''"), 's'), ["'\\''"]);
  assert.deepEqual(kinds(tokenize('s := `a\\'), 's'), ['`', 'a\\']);
  // The backslash before the line's end does not escape: the backtick on the next line closes the string.
  assert.deepEqual(kinds(tokenize('b` + y'), 's'), ['b`']);
  assert.deepEqual(kinds(tokenize('/* open'), 'c'), ['/*', ' open']);
  assert.deepEqual(kinds(tokenize('shut */ x'), 'c'), ['shut */']);
  assert.deepEqual(kinds(tokenize('func f() *T { return nil }'), 'k'), ['func', 'return', 'nil']);
});

test('Python: comments, prefixed and triple-quoted strings, and keywords', () => {
  const tokenize = tokenizer(pythonSyntax);
  assert.deepEqual(kinds(tokenize('x = 1  # note'), 'c'), ['# note']);
  const hash = tokenize('s = "#"');
  assert.deepEqual(kinds(hash, 's'), ['"#"']);
  assert.deepEqual(kinds(hash, 'c'), []);
  assert.deepEqual(kinds(tokenize('doc = """one'), 's'), ['"""', 'one']);
  assert.deepEqual(kinds(tokenize('two " still"""'), 's'), ['two " still"""']);
  assert.deepEqual(kinds(tokenize(`a = rb'x' + F"{a}"`), 's'), ["rb'x'", 'F"{a}"']);
  assert.deepEqual(kinds(tokenize('def f(match): return None'), 'k'), ['def', 'return', 'None']);
});

test('Java: reserved words, text blocks and block comments', () => {
  const scan = tokenizer(bundledLanguages.syntax('java'));
  assert.deepEqual(kinds(scan('String text = """'), 's'), ['"""']);
  assert.deepEqual(kinds(scan('/* string content */'), 's'), ['/* string content */']);
  assert.deepEqual(kinds(scan('"""; /* note'), 'c'), ['/*', ' note']);
  assert.deepEqual(kinds(scan('*/ public record Item(int size) {}'), 'k'), ['public', 'int']);
});

test('C: standard keywords and line comments recover after a line splice', () => {
  const scan = tokenizer(bundledLanguages.syntax('c'));
  assert.deepEqual(kinds(scan('constexpr char const *s = u8"/*"; // note'), 's'), ['u8"/*"']);
  assert.deepEqual(kinds(scan('// continuing \\'), 'c'), ['// continuing \\']);
  scan('/* This continues the line comment after splicing.');
  assert.deepEqual(kinds(scan('typeof_unqual(0) value;'), 'k'), ['typeof_unqual']);
});

test('C++: a multiline raw string cannot leave a block-comment state open', () => {
  const scan = tokenizer(bundledLanguages.syntax('cpp'));
  scan('constexpr auto raw = R"tag(');
  scan('/* this is a string');
  scan(')tag";');
  assert.deepEqual(kinds(scan('bool keep = true and not false; // result'), 'k'), ['bool', 'true', 'and', 'not', 'false']);
  assert.deepEqual(kinds(scan('auto word = u8"//";'), 's'), ['u8"//"']);
});

test('JSON: strings and lowercase literals without comments', () => {
  const scan = tokenizer(bundledLanguages.syntax('json'));
  const runs = scan('{"uri": "https://example.org/*", "value": [true, false, null, -2.5]}');
  assert.deepEqual(kinds(runs, 's'), ['"uri"', '"https://example.org/*"', '"value"']);
  assert.deepEqual(kinds(runs, 'k'), ['true', 'false', 'null']);
  assert.deepEqual(kinds(runs, 'c'), []);
});

test('CSS: an unquoted URL does not change the next line and property names stay intact', () => {
  const scan = tokenizer(bundledLanguages.syntax('css'));
  scan('.item { background: url(assets/image/*); }');
  const runs = scan('.font-family { --font: "Mono"; }');
  assert.deepEqual(kinds(runs, 'k'), []);
  assert.deepEqual(kinds(runs, 's'), ['"Mono"']);
});

test('Dockerfile: uppercase instructions and stage names without colouring shell words', () => {
  const scan = tokenizer(bundledLanguages.syntax('dockerfile'));
  assert.deepEqual(kinds(scan('FROM alpine AS build'), 'k'), ['FROM', 'AS']);
  assert.deepEqual(kinds(scan('RUN npm run build'), 'k'), ['RUN']);
  assert.deepEqual(kinds(scan('ENV PATH_NAME="foo#bar"'), 's'), ['"foo#bar"']);
  assert.deepEqual(kinds(scan('RUN printf foo#bar'), 'c'), []);
});

function unmeasuredFile(path: string, language = 0) {
  return { path, language, lines: null, functions: null, complexity: null, lineCoverage: null, diagnosticCount: 0 };
}

test('shell colours are selected by language and the .sh or .bash suffix', () => {
  const paths = ['bin/run.sh', 'bin/setup.BASH', 'init.zsh', 'config.fish', '.bashrc', 'bin/run', 'plain.sh'];
  useLanguages({ languages: [{ id: 'shell', analysed: false }, { id: 'text', analysed: false }],
    files: paths.map(path => unmeasuredFile(path, path === 'plain.sh' ? 1 : 0)) });
  const source = 'if test -f "setup #1"; then # setup';
  for (const path of paths.slice(0, 2)) {
    const result = sourceTokenizer(path)(source);
    assert.deepEqual(kinds(result, 'k'), ['if', 'then']);
    assert.deepEqual(kinds(result, 's'), ['"setup #1"']);
    assert.deepEqual(kinds(result, 'c'), ['# setup']);
    assert.equal(result.map(([, text]) => text).join(''), source);
  }
  for (const path of paths.slice(2)) assert.deepEqual(sourceTokenizer(path)(source), [['', source]]);
});

test('an inspected Bash file gets the same source colours as an uninspected shell file', () => {
  useLanguages({ languages: [{ id: 'shell', analysed: false }, { id: 'bash', analysed: true }],
    files: [unmeasuredFile('before.bash'), unmeasuredFile('after.bash', 1)] });
  const line = 'if test -f "setup #1"; then # setup';
  const before = sourceTokenizer('before.bash')(line);
  assert.deepEqual(kinds(before, 'c'), ['# setup']);
  assert.deepEqual(sourceTokenizer('after.bash')(line), before);
});

test('shell comments begin a word and quoted or escaped text keeps its characters', () => {
  useLanguages({ languages: [{ id: 'shell', analysed: false }], files: [unmeasuredFile('sample.sh')] });
  const scan = sourceTokenizer('sample.sh');
  assert.deepEqual(kinds(scan('#!/bin/sh'), 'c'), ['#!/bin/sh']);
  assert.deepEqual(kinds(scan('echo token#hash value${word#prefix};# note'), 'c'), ['# note']);
  assert.deepEqual(kinds(scan(String.raw`printf '%s\n' item\ #suffix \#escaped 'quoted'#literal`), 'c'), []);
  assert.deepEqual(kinds(scan("printf '%s' 'C:\\' # comment"), 'c'), ['# comment']);
  assert.deepEqual(kinds(scan(String.raw`printf '%s' "a\"#b" $'c\'#d' # note`), 's'), ['\'%s\'', '"a\\"#b"', "$'c\\'#d'"]);
  assert.deepEqual(kinds(scan('x=if echo fi.txt if-name if"suffix" "else"'), 'k'), []);
  scan("a line with an unmatched '");
  assert.deepEqual(kinds(scan('while :; do # next line'), 'k'), ['while', 'do']);
});

test('a shell language plugin can supply its own syntax for the viewer', () => {
  const syntax = { keywords: ['function'] };
  useLanguages({ languages: [{ id: 'shell', analysed: true, syntax }], files: [unmeasuredFile('main.bash')] });
  assert.deepEqual(kinds(sourceTokenizer('main.bash')('if # note'), 'c'), []);
  assert.deepEqual(kinds(sourceTokenizer('main.bash')('function helper'), 'k'), ['function']);
});

test('a language that exists only here gets colours with no viewer change', () => {
  const fixture: LanguageSyntax = { lineComments: [';'], strings: [{ quote: '~' }], keywords: ['zap'] };
  const expected = [['k', 'zap'], ['', ' '], ['s', '~a~'], ['', ' '], ['c', '; note']];
  assert.deepEqual(tokenizer(fixture)('zap ~a~ ; note'), expected);
  useLanguages({ languages: [{ id: 'fixture', analysed: true, syntax: fixture }, { id: 'plain', analysed: true }],
    files: [{ path: 'a.fixture', language: 0 }, { path: 'b.plain', language: 1 }] } as never);
  assert.equal(syntaxOf('a.fixture'), fixture);
  assert.deepEqual(tokenizer(syntaxOf('a.fixture'))('zap ~a~ ; note'), expected);
  assert.deepEqual(tokenizer(syntaxOf('b.plain'))('zap ~a~'), [['', 'zap ~a~']]);
});

test('a file is read by the language the inspection gives it', () => {
  useLanguages({ languages: [{ id: 'go', label: 'Go', analysed: true, syntax: goSyntax }, { id: 'typescript', label: 'TypeScript', analysed: true }],
    files: [{ path: 'cmd/main.go', language: 0 }, { path: 'src/a.ts', language: 1 }, { path: 'README', language: 7 }] } as never);
  assert.equal(languageIdOf('cmd/main.go'), 'go');
  assert.equal(languageIdOf('src/a.ts'), 'typescript');
  assert.equal(languageIdOf('README'), undefined);
  assert.equal(languageIdOf('nowhere.ts'), undefined);
  assert.equal(syntaxOf('cmd/main.go'), goSyntax);
  assert.equal(syntaxOf('README'), undefined);
  assert.deepEqual(tokenizer(undefined)('const a = 1'), [['', 'const a = 1']]);
});

test('configured C and C++ parsers retain the catalogue colours', () => {
  const languages = languageRegistry([c, cpp].map(plugin => bundledPlugin(plugin)));
  for (const id of ['c', 'cpp']) {
    const syntax = languages.syntax(id);
    assert.deepEqual(syntax, bundledLanguages.syntax(id));
    const scan = tokenizer(syntax);
    assert.deepEqual(kinds(scan('return "text"; // note'), 'k'), ['return']);
  }
  const scan = tokenizer(languages.syntax('cpp'));
  assert.deepEqual(kinds(scan('constexpr auto raw = u8R"('), 's'), ['u8R"(']);
  assert.deepEqual(kinds(scan('/* quote example "'), 's'), ['/* quote example "']);
  assert.deepEqual(kinds(scan(')"; return 1;'), 'k'), ['return']);
});

test('Kotlin, Scala, Rust and Swift close nested comments at the outer marker', () => {
  for (const plugin of [kotlin, scala, rust, swift]) {
    const scan = tokenizer(plugin.languages?.[0]?.syntax);
    assert.deepEqual(kinds(scan('/* first /* second /* third */'), 'c'), ['/*', ' first /* second /* third */'], plugin.id);
    assert.deepEqual(kinds(scan('next */ still outer'), 'c'), ['next */ still outer'], plugin.id);
    assert.deepEqual(kinds(scan('*/ return value'), 'k'), ['return'], plugin.id);
  }
});

test('Rust and Swift keep the closing hash count of the opening delimiter', () => {
  const rustScan = tokenizer(rust.languages?.[0]?.syntax);
  assert.deepEqual(kinds(rustScan('let a = br#####"first "#'), 's'), ['br#####"', 'first "#']);
  assert.deepEqual(kinds(rustScan('second"#####; return a;'), 'k'), ['return']);
  const swiftScan = tokenizer(swift.languages?.[0]?.syntax);
  assert.deepEqual(kinds(swiftScan('let a = ##"""'), 's'), ['##"""']);
  assert.deepEqual(kinds(swiftScan('/* text */ """#'), 's'), ['/* text */ """#']);
  assert.deepEqual(kinds(swiftScan('"""##'), 's'), ['"""##']);
  assert.deepEqual(kinds(swiftScan('return a'), 'k'), ['return']);
});

test('C# verbatim strings keep doubled closers and ordinary backslashes', () => {
  const scan = tokenizer(csharp.languages?.[0]?.syntax);
  assert.deepEqual(kinds(scan('string s = @"first ""quoted""'), 's'), ['@"', 'first ""quoted""']);
  assert.deepEqual(kinds(scan('/* string content */'), 's'), ['/* string content */']);
  assert.deepEqual(kinds(scan('last"; return s;'), 'k'), ['return']);
  assert.deepEqual(kinds(scan('return @"C:\\temp\\";'), 's'), ['@"', 'C:\\temp\\"']);
});

test('Dart, Elixir and Zig colour basic lexical forms without carrying unmatched quotes forward', () => {
  const cases = [[dart, '//', 'return'], [elixir, '#', 'fn'], [zig, '//', 'return']] as const;
  for (const [plugin, comment, keyword] of cases) {
    const scan = tokenizer(plugin.languages?.[0]?.syntax);
    assert.equal(kinds(scan('"line without a closer'), 's').join(''), '"line without a closer', plugin.id);
    const runs = scan(keyword + ' "literal ' + comment + ' inside" ' + comment + ' note');
    assert.deepEqual(kinds(runs, 'k'), [keyword], plugin.id);
    assert.deepEqual(kinds(runs, 'c'), [comment + ' note'], plugin.id);
  }
});

test('R and Go module paths keep keyword-like names and quoted comment markers intact', () => {
  const rScan = tokenizer(r.languages?.[0]?.syntax);
  const rRuns = rScan('.if <- `data#segment` # note');
  assert.deepEqual(kinds(rRuns, 'k'), []);
  assert.equal(kinds(rRuns, 's').join(''), '`data#segment`');
  assert.deepEqual(kinds(rRuns, 'c'), ['# note']);
  const goScan = tokenizer(bundledLanguages.syntax('go-module'));
  const goRuns = goScan('require example.com/go/module v1.0.0 // indirect');
  assert.deepEqual(kinds(goRuns, 'k'), []);
  assert.deepEqual(kinds(goRuns, 'c'), ['// indirect']);
  assert.equal(kinds(goScan('module `example.com/quoted`'), 's').join(''), '`example.com/quoted`');
});

test('TOML colours comment markers according to basic and literal string boundaries', () => {
  const scan = tokenizer(bundledLanguages.syntax('toml'));
  assert.deepEqual(kinds(scan('title = "build #1" # example'), 'c'), ['# example']);
  assert.deepEqual(kinds(scan("path = 'C:\\temp\\' # literal"), 'c'), ['# literal']);
  assert.deepEqual(kinds(scan('body = """'), 's'), ['"""']);
  assert.deepEqual(kinds(scan('text # body'), 's'), ['text # body']);
  assert.deepEqual(kinds(scan('""" # end'), 'c'), ['# end']);
});
