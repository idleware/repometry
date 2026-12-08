# Languages

Repometry parses source files itself. You need no compiler or language tools.

| Package | Languages |
| --- | --- |
| `repometry` | JavaScript, TypeScript, Vue, Svelte, Go, Python, Java, PHP |
| `@repometry/all` | The same, and Ruby, Kotlin, HCL (Terraform), Lua, Scala, Elixir, Rust, R, Zig, OCaml, Perl, C#, C, C++, Swift, Bash, Dart, Objective-C, PowerShell, Haskell, Erlang, Groovy, F#, Julia, Clojure |
| `@repometry/cli` | None |

In Vue and Svelte components Repometry measures the top-level `<script>` blocks, not template expressions or `<style>` blocks.

C, C++, Objective-C, PowerShell, Erlang, Groovy, F# and Julia are experimental. The C and C++ parsers can miss declarations that depend on macro expansion and code split by preprocessor branches. Objective-C has similar limits around macros. PowerShell can miss unquoted paths and script blocks, Erlang macros in `catch` clauses, Groovy test DSLs, F# preprocessor directives, and Julia some macros. Where a parser can't read part of a file, Repometry measures the rest and reports the gap.

What counts as one function:

- each Haskell equation, Erlang clause and Elixir `def` clause;
- each Julia method and each Clojure arity;
- each F# binding with arguments, method and lambda.

Objective-C measures `.m` files and Groovy doesn't measure `Jenkinsfile`; to measure them, add `.h` headers or `**/Jenkinsfile` to the plugin's `include` in your profile. Clojure's `.edn` files are data and aren't measured.

## Add a language

Install its package next to Repometry and list it in `repometry.config.json`:

```sh
npm install --save-dev @repometry/language-ruby
```

```json
{ "plugins": ["@repometry/language-ruby"] }
```

To support another language, [write a plugin](plugins.md#languages).
