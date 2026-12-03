<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/idleware/repometry/master/.github/assets/readme-header-dark.svg">
    <img src="https://raw.githubusercontent.com/idleware/repometry/master/.github/assets/readme-header-light.svg" alt="repometry" width="287" height="48">
  </picture>
</h1>

<p align="center">Track repository metrics without SaaS</p>

<p align="center">
  <a href="https://idleware.github.io/repometry/#overview?area=maintainability"><img src="https://idleware.github.io/repometry/maintainability.svg" alt="Maintainability"></a>
  <a href="https://idleware.github.io/repometry/#overview?area=coverage"><img src="https://idleware.github.io/repometry/coverage.svg" alt="Coverage"></a>
  <a href="https://idleware.github.io/repometry/#overview?area=security"><img src="https://idleware.github.io/repometry/security.svg" alt="Security"></a>
</p>

Git can serve as a project’s single source of truth for code, tests, docs, and CI configuration. Repometry lets you keep coverage and maintainability metrics alongside your code, commit by commit.

## Demo

[idleware.github.io/repometry](https://idleware.github.io/repometry/)

## Install

Node.js 24 or later.

```sh
npm install --global repometry   # or run any command with npx
```

| Package | Includes | Installed size |
| --- | --- | --- |
| `@repometry/core` | The engine: data model, plugin API and analysis pipeline, for use from code; no command, no languages embedded | 4 MB |
| `@repometry/cli` | + the `repometry` command, built-in inspections and the report viewer; no [languages](docs/native-languages.md) embedded | 8 MB |
| `repometry` | + JavaScript, TypeScript, Go, Python, Java, PHP | 20 MB |
| `@repometry/all` | + Ruby, Kotlin, HCL, Lua, Scala, Elixir, Rust, R, Zig, OCaml, Perl, C#, C, C++, Swift, Bash, Dart; dependency advisories, registry metadata and linters | 58 MB |

## Usage

| Command | What it does |
| --- | --- |
| `npx repometry https://github.com/OWNER/REPO.git` | Analyze a remote repository and open its report |
| `npx repometry git@github.com:microsoft/TypeScript.git HEAD~25..HEAD` | The same over SSH, for the last 25 commits |
| `repometry analyze` | Inspect HEAD and save it under `.repometry/` |
| `repometry analyze HEAD~50..HEAD --skip-saved` | Inspect the last 50 commits |
| `repometry analyze --import lcov=coverage/lcov.info` | Add coverage or scanner results |
| `repometry view` | Open the report |
| `repometry report html` | Export a static report |
| `repometry review origin/main` | Check the issues a change adds on its lines |
| `repometry help` | List every command |

Shared options go in `repometry.config.json`. A report shows everything its store holds; publish it only where that data may go.

## Docs

[Commands and configuration](docs/cli.md) · [CI](docs/ci.md) · [Languages](docs/native-languages.md) · [Plugins](docs/plugins.md) · [Linters](docs/cli.md#linters) · [Dependencies](docs/cli.md#license-checks) · [Store](docs/store.md) · [Network](docs/network.md) · [Metrics](docs/metrics.md)

## License

[MIT](LICENSE)
