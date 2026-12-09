# Languages

Repometry parses source files itself. You need no compiler or language tools.

| Package | Languages |
| --- | --- |
| `repometry` | JavaScript, TypeScript, Vue, Svelte, Go, Python, Java, PHP |
| `@repometry/all` | The same, and Ruby, Kotlin, HCL (Terraform), Lua, Scala, Elixir, Rust, R, Zig, OCaml, Perl, C#, C, C++, Swift, Bash, Dart, Objective-C, PowerShell, Haskell, Erlang, Groovy, F#, Julia, Clojure, Fortran, Delphi/Pascal, MATLAB (explicit include), Solidity |
| `@repometry/cli` | None |

In Vue and Svelte components Repometry measures the top-level `<script>` blocks, not template expressions or `<style>` blocks.

C, C++, Objective-C, PowerShell, Erlang, Groovy, F#, Julia, Fortran and Delphi/Pascal are experimental. On public repositories their parsers often fail on part of a file:

- C, C++ and Objective-C on declarations that depend on macros or are split by `#if` branches;
- PowerShell on unquoted paths and script blocks;
- Erlang on macros in `catch` clauses;
- Groovy on test DSLs;
- F# on preprocessor directives;
- Julia on some macros;
- Fortran on fixed-form code, source fragments and preprocessor macros;
- Delphi/Pascal on conditional directives and old inline assembler.

Where a parser can't read part of a file, Repometry measures the rest and the report says so.

Repometry reads C and C++ source as written, without a build, so it doesn't see what macros expand to. Of the functions written in the source that the compiler sees, it finds 93–95% in Redis and curl and 98% in LevelDB. In fmt, whose C++ wraps many declarations in macros, it finds about 70%.

What counts as one function:

- each Haskell equation, Erlang clause and Elixir `def` clause;
- each Julia method and each Clojure arity;
- each F# binding with arguments, method and lambda;
- each Fortran function, subroutine and implemented module procedure;
- each Delphi/Pascal procedure, function, method and anonymous routine with a body;
- each MATLAB function, including nested and local functions, and each anonymous function;
- each Solidity function, modifier, constructor, fallback and receive.

Some files are measured only when you assign them with the plugin's `include` in your profile:

- `.h` headers, which C measures by default; include them in the C++ or Objective-C plugin to measure them as that language;
- MATLAB `.m` files, which Objective-C measures by default, for example `{"plugins":[{"use":"@repometry/language-matlab","include":["matlab/**/*.m"]}]}`;
- Groovy's `Jenkinsfile`, with `**/Jenkinsfile`;
- Pascal source in `.pp` or `.inc` files.

A plugin's `include` always wins over default detection by extension. Two plugins that both include the same path are a configuration error. Fortran measures free-form `.f90`, `.f95`, `.f03` and `.f08` files; fixed-form `.f` and `.for` files aren't measured. Clojure's `.edn` files and Delphi's `.dpk` package files aren't measured.

## Add a language

Install its package next to Repometry and list it in `repometry.config.json`:

```sh
npm install --save-dev @repometry/language-ruby
```

```json
{ "plugins": ["@repometry/language-ruby"] }
```

To support another language, [write a plugin](plugins.md#languages).
