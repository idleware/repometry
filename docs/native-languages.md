# Languages

Repometry parses source files itself. You need no compiler or language tools.

| Package | Languages |
| --- | --- |
| `repometry` | JavaScript, TypeScript, Vue, Svelte, Go, Python, Java, PHP |
| `@repometry/all` | The same, and Ruby, Kotlin, HCL (Terraform), Lua, Scala, Elixir, Rust, R, Zig, OCaml, Perl, C#, C, C++, Swift, Bash, Dart |
| `@repometry/cli` | None |

In Vue and Svelte components Repometry measures the top-level `<script>` blocks, not template expressions or `<style>` blocks.

C, C++ and Swift are experimental. On public repositories their parsers often fail on part of a file: C and C++ on macros, and Swift on conditional compilation. Where a parser can't read part of a file, Repometry measures the rest and the report says so.

## Add a language

Install its package next to Repometry and list it in `repometry.config.json`:

```sh
npm install --save-dev @repometry/language-ruby
```

```json
{ "plugins": ["@repometry/language-ruby"] }
```

To support another language, [write a plugin](plugins.md#languages).
