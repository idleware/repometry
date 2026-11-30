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
  <a href="https://idleware.github.io/repometry/#overview?area=legal"><img src="https://idleware.github.io/repometry/legal.svg" alt="Legal"></a>
</p>

Git can serve as a project’s single source of truth for code, tests, docs, and CI configuration. Repometry lets you keep coverage and maintainability metrics alongside your code, commit by commit.

## Demo 
[https://idleware.github.io/repometry/](https://idleware.github.io/repometry/)

## Requirements

Node.js >=24

Repometry analyses JavaScript, TypeScript, Go, Python, Java and PHP with no extra tools. Ruby, Kotlin, HCL (Terraform), Lua, Scala, Elixir, Rust, R, Zig, OCaml, Perl, C#, C, C++, Swift, Bash and Dart come with `@repometry/all` or as plugins. See [Languages](docs/native-languages.md). Generating coverage uses your project's own test tools.

## Install

```sh
# Run without installing.
npx repometry help

# Or install the repometry command.
npm install --global repometry
```

### Which package

| Package | Languages | Install size |
| --- | --- | --- |
| `@repometry/cli` | JavaScript, TypeScript | about 8 MB |
| `repometry` | The above, Go, Python, Java, PHP | about 15 MB |
| `@repometry/all` | Every language: the above, Ruby, Kotlin, HCL, Lua, Scala, Elixir, Rust, R, Zig, OCaml, Perl, C#, C, C++, Swift, Bash, Dart. Also `@repometry/advisories`, off until listed in `plugins` | about 50 MB |

Every package uses the `repometry` command. If several are installed together, the command uses the largest distribution.

To add a language to `@repometry/cli`, install its `@repometry/language-*` package with your package manager and list it in `plugins`. Repometry never installs a plugin. See [Packages](docs/cli.md#packages).

## Usage

Run these commands in your repository. Without an install, start each with `npx`.

| Command | What it does |
| --- | --- |
| `repometry analyze` | Analyze HEAD and save its inspection under `.repometry/`. |
| `repometry analyze HEAD~50..HEAD --skip-saved` | Build history for the last 50 commits, oldest first, skipping saved inspections. A long range uses every core; `--concurrency N` sets a limit. |
| `repometry analyze --import lcov=coverage/lcov.info --import sarif=results.sarif` | Import coverage and scanner results. Repeat `--import` for each file. [Commands and configuration](docs/cli.md#analysis-options) lists the formats, such as `cobertura` for `coverage.xml`. |
| `repometry view` | Open the report locally on a free port. Use `--port 3030` to choose a port. |
| `repometry report html` | Export a static report to `.repometry/report/html`. Use `repometry report html=DIR` for another folder. The folder must be empty or hold an earlier export. See [Report and view](docs/cli.md#report-and-view). |
| `repometry review origin/main --import lcov=coverage/lcov.info` | Report the issues a change adds or worsens on the lines it changes, and their coverage. See [Review](docs/cli.md#review). |
| `repometry store check --repair --from git:origin/repometry` | Check saved inspections. `--repair` restores missing data from a copy. |
| `repometry history` | List saved inspections. `show REVISION` prints one report. See [Reading inspections](docs/store.md#reading-inspections). |
| `repometry projects DIR` | Build an index page for a folder of exported reports. See [Projects index](docs/cli.md#projects-index). |
| `repometry plugins` | List the effective plugins and the supported formats. See [The plugins command](docs/cli.md#the-plugins-command). |
| `repometry help analyze` | Get help for a command. |

`repometry.config.json` holds the options that every run shares: exclusions, ignore rules, components, plugins and limits for `review`. See [Configuration](docs/cli.md#configuration). To add a plugin, see [Write a plugin](docs/plugins.md) and [Docker plugins](docs/process-plugins.md).

A report shows everything the store holds, so publish it only where you would publish that data.

Upgrading from 0.10? See [Upgrading from 0.10](docs/cli.md#upgrading-from-010).

## Dependencies

Repometry reads the dependencies from lockfiles: each package and version, whether the project uses it directly or another package brings it in, and the groups the package manager records, such as `dev`.

- **Licenses.** Each package's license is checked against a policy, with exceptions per package. Licenses come from npm, Composer and R `renv` lockfiles, from the local Go module cache, or from an imported CycloneDX or SPDX SBOM. See [License checks](docs/cli.md#license-checks).
- **Known vulnerabilities.** The optional `@repometry/advisories` package checks each version against [OSV](https://osv.dev/). Only the names and versions of public registry packages leave the machine. See [Dependency advisories](docs/cli.md#dependency-advisories).

## License

[MIT](LICENSE)
