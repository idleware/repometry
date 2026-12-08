# Languages

Repometry parses source files itself. You need no compiler or language tools.

| Package | Languages |
| --- | --- |
| `repometry` | JavaScript, TypeScript, Vue, Svelte, Go, Python, Java, PHP |
| `@repometry/all` | The same, and Ruby, Kotlin, HCL (Terraform), Lua, Scala, Elixir, Rust, R, Zig, OCaml, Perl, C#, C, C++, Swift, Bash, Dart, Objective-C, PowerShell, Haskell, Erlang |
| `@repometry/cli` | None |

In Vue and Svelte components Repometry measures the top-level `<script>` blocks, not template expressions or `<style>` blocks.

C, C++, Swift, Objective-C, PowerShell and Erlang are experimental. On public repositories their parsers often fail on part of a file: C, C++ and Objective-C on macros, Swift on conditional compilation, PowerShell on unquoted paths and script blocks, and Erlang on macros in `catch` clauses. Where a parser can't read part of a file, Repometry measures the rest and the report says so.

Objective-C measures `.m` files; to measure `.h` headers with it, assign them to the Objective-C plugin in your profile. Each Haskell equation and each Erlang clause counts as one function, as each Elixir `def` clause does.

## Add a language

Install its package next to Repometry and list it in `repometry.config.json`:

```sh
npm install --save-dev @repometry/language-ruby
```

```json
{ "plugins": ["@repometry/language-ruby"] }
```

To support another language, [write a plugin](plugins.md#languages).
