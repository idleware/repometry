# Languages

Repometry parses the languages below inside Node.js: no compiler, interpreter, download or cache. JavaScript and TypeScript use Babel, the others tree-sitter grammars compiled to WebAssembly. `@repometry/cli` parses no language by itself.

Each tree-sitter language is plugin `language-<id>` in package `@repometry/language-<id>`, with operation `language-<id>/parse`. JavaScript and TypeScript are plugin `babel-syntax` in package `@repometry/language-javascript`, with operation `babel-syntax/parse`; the package also holds the `js-security` checks. A grammar loads with the first file of its language. Another plugin that provides one of these languages competes with it, and a [`parsers`](cli.md#parsers) entry chooses; [Languages](plugins.md#languages) lists the fields of a language.

## Supported languages

| Language | ID | Files | Built into | Notes |
| --- | --- | --- | --- | --- |
| JavaScript | `javascript` | `.js`, `.mjs`, `.cjs`, `.jsx` | `repometry` | |
| TypeScript | `typescript` | `.ts`, `.mts`, `.cts`, `.tsx` | `repometry` | |
| Go | `go` | `.go` | `repometry` | |
| Python | `python` | `.py` | `repometry` | |
| Java | `java` | `.java` | `repometry` | |
| PHP | `php` | `.php` | `repometry` | |
| Ruby | `ruby` | `.rb` | `@repometry/all` | |
| Kotlin | `kotlin` | `.kt`, `.kts` | `@repometry/all` | |
| HCL | `hcl` | `.hcl`, `.tf`, `.tfvars` | `@repometry/all` | |
| Lua | `lua` | `.lua` | `@repometry/all` | |
| Scala | `scala` | `.scala` | `@repometry/all` | |
| Elixir | `elixir` | `.ex`, `.exs` | `@repometry/all` | |
| R | `r` | `.r`, `.R` | `@repometry/all` | |
| OCaml | `ocaml` | `.ml`, `.mli` | `@repometry/all` | |
| Perl | `perl` | `.pl`, `.pm` | `@repometry/all` | `.t` test files are listed, not analysed. |
| Rust | `rust` | `.rs` | `@repometry/all` | Partial files. |
| Zig | `zig` | `.zig` | `@repometry/all` | Partial files. |
| C# | `csharp` | `.cs` | `@repometry/all` | Partial files, mostly around preprocessor directives. |
| C | `c` | `.c`, `.h` | `@repometry/all` | Experimental: macros and conditional compilation hide code. Partial files. |
| C++ | `cpp` | `.cc`, `.cpp`, `.cxx`, `.hpp`, `.hh` | `@repometry/all` | Experimental, as C. Partial files. `.h` goes to C unless the config gives it to C++. |
| Dart | `dart` | `.dart` | `@repometry/all` | Experimental. A file with a full-file parse error keeps line data only. |
| Swift | `swift` | `.swift` | `@repometry/all` | Experimental: some valid constructs are unreadable. Partial files. |
| Bash | `bash` | `.sh`, `.bash` | `@repometry/all` | Experimental: some extended glob patterns hide functions. Partial files. |

`@repometry/all` includes everything `repometry` does. A partial file has code the grammar cannot read: it keeps its lines and every function outside that code, and the report counts such files. A file of a language without a plugin stays in the inventory as not analysed.

### Add a language to a smaller package

Install the language package next to Repometry and list it:

```sh
npm install @repometry/language-kotlin
```

```json
{ "plugins": ["@repometry/language-kotlin"] }
```

A built-in language needs no entry; `"plugins": ["language-java"]` configures it by ID or by package name. With `@repometry/cli` alone, `@repometry/language-javascript` adds the parser only: the `js-security` checks come with `repometry` and `@repometry/all`. See [References](cli.md#references).

## Measurements

Every language measures lines, code and comment lines, functions, cyclomatic and cognitive complexity per function, structural check inputs and duplication. Lines are 1-based. Nested functions score separately, class bodies count toward the file score only, anonymous functions show as `(anonymous)`, and named methods and nested functions keep [qualified names](metrics.md#code-structure). A source file that is not valid UTF-8 is rejected with a diagnostic.

| | Go | Python | Java | Ruby | PHP | Kotlin |
| --- | --- | --- | --- | --- | --- | --- |
| Label and colour | Go, `#00add8` | Python, `#3572a5` | Java, `#b07219` | Ruby, `#701516` | PHP, `#4f5d95` | Kotlin, `#a97bff` |
| Classes | no | yes | yes | yes | yes | yes |
| Columns | bytes | code points | code points | code points | bytes | code points |
| Source encoding | UTF-8 | PEP 263 or UTF-8 | UTF-8 | UTF-8 | UTF-8 | UTF-8 |
| Syntax colours | yes | yes | yes | no | no | yes |
| Duplication scheme | `go-tokens/v1` | `python-tokens/v1` | `java-tokens/v1` | `ruby-tokens/v1` | `php-tokens/v1` | `kotlin-tokens/v1` |

A language without syntax colours shows as plain text. Colouring details:

- C and C++ use the file-type catalogue's colours; C++ colours raw strings with an empty delimiter.
- Kotlin, Scala, Rust and Swift colour nested block comments. Rust and Swift colour raw strings with markers up to eight characters. C# colours verbatim strings with doubled quotes.
- Dart, Elixir and Zig colour line comments, ordinary quoted literals and reserved words. R and `go.mod` colour line comments and ordinary quoted forms.
- Colouring is limited for interpolation, Rust lifetimes, C++ raw strings with custom delimiters, Dart nested comments, Elixir sigils, Zig multiline strings and R raw strings.

### Complexity

These rules feed the shared [debt model](metrics.md#technical-debt):

- Cyclomatic complexity starts at one; cognitive complexity at zero.
- A cognitive decision adds one plus its nesting depth. An `else if` or `elif` adds one at the original depth, and a separate `else` adds one.
- A run of the same boolean operator adds one.
- Only explicit `return` statements count as returns.
- File scores include functions, methods and code outside them.

### Go and Python rules

- Go: cyclomatic adds one per `if`, loop, non-default switch or select clause, `&&` and `||`. Switch, type switch and select are nested decisions whose clauses add no cognitive points. Labeled jumps add one. Functions include function literals. Parameter counts exclude the receiver.
- Python: cyclomatic adds one per decision in conditions, loops, exception handlers, conditional expressions, boolean operands after the first, comprehensions, and refutable pattern cases and guards. Match dispatch, guards, each comprehension loop or filter, and exception handlers are cognitive decisions; `try`, `finally` and `with` add no depth. Functions include async functions and lambdas. Parameter counts include `self`, `cls` and each variadic parameter.

### HCL rules

HCL has no functions, classes or complexity. It measures:

- lines, code lines and comment lines;
- blocks, `repometry.hcl-blocks/v1`, a file metric under Size: every block declaration, nested and unlabelled ones included, but not attributes or object literals;
- duplication, scheme `hcl-tokens/v1` with the common thresholds; the similar sequence keeps block kinds, keys and operators and replaces literals.

`.tf.json` files stay JSON. A template that is valid HCL only after expansion, such as a Go format string with `%q`, is rejected with a diagnostic; in test corpora that was 0% of Terraform module files and about 1.8% of Packer files. The grammar keeps its upstream Apache-2.0 license file next to it in the package.

### Java, Ruby, PHP and Kotlin rules

| | Java | Ruby |
| --- | --- | --- |
| Function | A method or constructor with a body, a compact record constructor, a lambda. A method signature without a body is skipped. | A `def`, a singleton method, an arrow lambda. A block and a `lambda` or `proc` call belong to the enclosing function. |
| Class | Class, interface, annotation, enum, record | Class and `class << object` body. A module qualifies names and is not counted. |
| Cyclomatic adds one for | `if`, `else if`, loops, `catch`, `?:`, non-default `case`, `&&`, `\|\|` | `if`, `unless`, `elsif`, loops, each `when`, `in` or `rescue`, a postfix modifier, `?:`, `&&`, `\|\|`, `and`, `or` |
| Cognitive nests | the same constructs except `case`; a `switch` nests | conditionals, loops, `case`, `rescue`, `?:`, modifiers. A `when` and the `else` arm of a `case` add nothing |
| Extra cognitive points | A labelled `break` or `continue` | none |
| Parameters | Each parameter. A receiver parameter does not count. | Each formal parameter, including rest, keyword, block and forwarding |

| | PHP | Kotlin |
| --- | --- | --- |
| Function | A function or method with a body, a closure, an arrow function. An abstract or interface method without a body is skipped. | A function with a body, an anonymous function, a lambda, a secondary constructor, a property accessor. A primary constructor and a function without a body are skipped. |
| Class | Class, anonymous class, interface, trait, enum | Class, interface, enum, named and companion object, object expression |
| Cyclomatic adds one for | `if`, `elseif`, loops, `catch`, `?:`, non-default `case` or `match` arm, `&&`, `\|\|`, `and`, `or`, `??`, `??=`, `?->` | `if`, `else if`, loops, non-`else` `when` entry, `catch`, `?:`, `&&`, `\|\|` |
| Cognitive nests | `if`, loops, `switch`, `match`, `catch`, `?:`. `try`, `finally`, `case` and null-aware operators add nothing | `if`, loops, `when`, `catch`. `?:` adds to cyclomatic only |
| Extra cognitive points | `goto`, a numeric `break` or `continue` level | none |
| Parameters | Each parameter. Closure `use` variables do not count. | Each value parameter. Receivers, `it` and defaults do not count. |

- A `when` entry or `match` arm with several values adds one. PHP scores `elseif` and `else if` the same.
- A nameless Kotlin function is named `constructor`, `property.get` or `property.set`; a nameless companion object is `Companion`.
- Java, Ruby and Kotlin count a line with code and a comment as code. Ruby counts `=begin` blocks as comments and heredoc text as code. Kotlin counts triple-quoted string text as code. PHP counts markup outside `<?php` tags as code.

## Duplication

Duplication compares tokens, only between files of the same language; [Technical debt](metrics.md#technical-debt) gives the matching and costs.

A candidate is a declaration, statement or block with at least 50 significant tokens over at least 12 code lines. Files under 12 code lines have none, and import declarations never are. A definition and its inner block can both be candidates; candidates with the same token range count once. Each candidate gets two fingerprints, recorded under the scheme `<language>-tokens/v1`:

- exact: a hash of the token spellings;
- similar: the same with each identifier and literal replaced by its kind.

Comments, whitespace and layout do not change a fingerprint.

### Token sequence

- A token is a lexical token as the language's own lexer reports it, minus the tokens its section below omits.
- A candidate's tokens are those starting inside its source range; they are consecutive in the file.
- An exact entry is the spelling's length in UTF-16 code units, a colon and the spelling: `main` gives `4:main`.
- A similar entry replaces a token that has a kind with `!kind:`: `main` gives `!identifier:`. Other tokens keep their exact entry.
- A fingerprint is the base64url SHA-256 of the candidate's concatenated entries.
- A candidate's line count is the code lines from its first to its last token, inclusive.

### Java, Ruby, PHP and Kotlin tokens

The sequence omits comments and whitespace, and in PHP also `<?php` tags and the markup outside them. The similar sequence replaces identifiers and literals (strings, numbers, booleans, null) with their kind. A Kotlin interpolated expression keeps its tokens. Candidates are declarations, bodies, clauses, statements, and multi-line control flow or expressions.

### Go tokens

The sequence follows `go/scanner`.

- Omit comments, whitespace and the semicolons inserted at newlines. Keep explicit semicolons, keywords, operators and punctuation.
- Spell a raw string literal without its carriage returns.
- Kinds: `identifier` (including predeclared names, `true`, `false`, `nil`, `iota`), `string` (raw and interpreted), `rune`, `integer`, `float`, `imaginary`.
- `_` has no kind and stays `_`.

| Candidates | Syntax |
| --- | --- |
| Declarations | `const`, `var` and `type` declarations, function and method declarations, function literals |
| Statements | assignment, short variable declaration, increment, decrement, expression, send, `return`, `break`, `continue`, `goto`, `fallthrough`, labeled, `go`, `defer`, `if`, `for`, expression switch, type switch, `select` |
| Clauses | expression case, type case, communication case, `default` |
| Blocks | every `{ … }` block |

### Python tokens

The sequence follows Python's `tokenize`.

- Omit the encoding marker, comments, indentation and dedentation, line endings and continuations. Keep keywords, operators and punctuation.
- `match`, `case`, `type`, `__future__`, `print` and `exec` are always identifiers.
- A quoted string with its prefix is one token; f-string parts join into one token.
- Kinds: `identifier`, `boolean` (`True`, `False`), `none` (`None`), `string`, `integer`, `float`, `imaginary` (ending in `j` or `J`).
- `_` has no kind and stays `_`, also as a wildcard.

| Candidates | Syntax |
| --- | --- |
| Definitions | `def`, `class`, `lambda`, `type` alias statements |
| Statements | expression, `assert`, `break`, `continue`, `del`, `global`, `nonlocal`, `pass`, `raise`, `return`, `exec` and `print` statements |
| Compound | `if`, `elif`, `for`, `while`, `try`, `except`, `except*`, `with`, `match`, `case` |
| Blocks | every indented suite |

## Failure and limits

A file the parser cannot parse gets one diagnostic from `language-<id>/parse`, with the 1-based line and column of the first rejected token and, when known, the expected token. Go columns count bytes, Python columns characters. Operations reading its structure are blocked with `Unavailable inputs: syntax`. The file stays in the inventory as not analysed, the inspection is partial, and the run goes on.

```text
Expected ")" at line 2, column 8
Expected ":" or "->" at line 1, column 8
Unexpected syntax at line 3, column 9
```

A Go file without a leading package clause gets `Expected a package clause at line 1, column 1`.

Unlike the compilers:

- Python 2 files, and Python nested deeper than CPython allows, are measured.
- Kotlin, PHP and Ruby keep line metrics on a syntax error and measure the intact declarations; the report records the error location and how many declarations were omitted. Known gaps: Kotlin suspend lambdas, PHP heredocs containing `<?php`, some modern Ruby patterns. Undecodable files still fail.
- Duplication fingerprints depend on token-level formatting, such as a trailing comma or adjacent string literals.
- Memory grows with file size: about 110 to 160 MB per MiB of Go or Python source, so 0.3 GB for a 1 MiB file and 1.1 to 1.6 GB for 10 MiB. Expect similar growth in other languages.

## Profile

An inspection's profile records:

- the language plugins that parsed at least one file;
- the grammars they used, by name and version, such as `tree-sitter-go` `0.25.0` or `@tree-sitter-grammars/tree-sitter-kotlin` `1.1.0`;
- the `include` globs of the languages present.

A grammar change for a language the repository lacks does not change its profile; one it uses does. Trends then shows "Inspection profile changed", and no trend delta crosses it.

## Importing coverage

Generate coverage with the project's tools; importing it needs none.

```sh
go test -coverprofile=coverage.out ./...
npx repometry analyze --import go-cover=coverage.out

coverage run -m pytest
coverage lcov -o coverage.lcov
npx repometry analyze --import lcov=coverage.lcov

coverage xml -o coverage.xml
npx repometry analyze --import cobertura=coverage.xml
```

- Go: `set`, `count` and `atomic` profiles. Module-qualified paths map through the modules in the inspected revision. Each nonempty block adds hits to its lines, and overlapping blocks give a line the greatest count in that profile. Repeat `--import` to combine profiles.
- Python LCOV gives line, branch and function coverage when the tool writes them.
- Cobertura: the XML of coverage.py, c8, Istanbul, coverlet, PHPUnit and others. Each class `filename` maps to a repository file: an absolute name is the only candidate, and a relative one is tried under each `<source>` and the repository root. One matching file of the revision is used; two or more fail with `Ambiguous Cobertura source`; none is a coverage gap, `LCOV source is outside the inspected file set`. `--import-root` does not apply. In `imports`, write `cobertura=PATH` relative to the repository root.
- Cobertura line hits come from each class's `<lines>`, branches from their `condition-coverage`, and functions from `<methods>`, declared on a method's first line. coverage.py writes no methods, so use its LCOV output for function coverage.
