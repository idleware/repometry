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

| Package | Languages | Size |
| --- | --- | --- |
| `@repometry/cli` | None; add [language packages](docs/native-languages.md) | 3 MB |
| `repometry` | JavaScript, TypeScript, Go, Python, Java, PHP | 15 MB |
| `@repometry/all` | + Ruby, Kotlin, HCL, Lua, Scala, Elixir, Rust, R, Zig, OCaml, Perl, C#, C, C++, Swift, Bash, Dart; dependency advisories, registry metadata and linters | 50 MB |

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

## Dependencies

Repometry reads packages, versions and groups from lockfiles. It checks licenses against a policy, with `@repometry/registry` reads the licenses that lockfiles lack from the public registries, and with `@repometry/advisories` checks versions against [OSV](https://osv.dev/); only public package names and versions leave the machine.

## Linters

`@repometry/lint-oxlint`, `@repometry/lint-eslint`, `@repometry/lint-shellcheck` and `@repometry/lint-stylelint` run the oxlint, ESLint, ShellCheck or Stylelint you have installed and save its findings with each inspection, commit by commit. See [Linters](docs/cli.md#linters).

## Docs

[Commands and configuration](docs/cli.md) · [CI](docs/ci.md) · [Languages](docs/native-languages.md) · [Plugins](docs/plugins.md) · [Store](docs/store.md) · [Metrics](docs/metrics.md)

## License

[MIT](LICENSE)
