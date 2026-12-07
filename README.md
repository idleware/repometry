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
| `repometry` | JavaScript, TypeScript, Vue, Svelte, Go, Python, Java, PHP | 20 MB |
| `@repometry/all` | Every [language](docs/native-languages.md) and [plugin](docs/cli.md#plugins) | 58 MB |
| `@repometry/cli` | The command without languages | 8 MB |
| `@repometry/core` | The engine, for use from code | 4 MB |

With npx, plugins from the config need `npx @repometry/all …`, or `npx -p repometry -p PLUGIN repometry …`.

## Usage

| Command | What it does |
| --- | --- |
| `repometry https://github.com/OWNER/REPO.git` | Analyze any repository and serve its report |
| `repometry analyze` | Inspect HEAD and save it under `.repometry/` |
| `repometry analyze HEAD~50..HEAD --skip-saved` | Inspect the last 50 commits |
| `repometry analyze --import lcov=coverage/lcov.info` | Inspect HEAD with its test coverage |
| `repometry view` | Open the report |
| `repometry report html` | Export a static report |
| `repometry review origin/main` | Check the issues a change adds |
| `repometry review origin/main --html DIR` | Save that check as a report to open with `repometry view DIR` |
| `repometry help` | List every command |

A report shows everything its store holds, so publish it only where that data may go.

## Docs

[Commands and configuration](docs/cli.md) · [CI](docs/ci.md) · [Languages](docs/native-languages.md) · [Plugins](docs/plugins.md) · [Metrics](docs/metrics.md) · [Store](docs/store.md) · [Network](docs/network.md)

## License

[MIT](LICENSE)
