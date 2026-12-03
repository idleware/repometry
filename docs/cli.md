# Commands and configuration

## Packages

The [README](../README.md#install) lists the packages. Each installs the `repometry` command; with several installed, the command runs the largest. `repometry --version` prints the active one.

`repometry` and `@repometry/all` have their languages built in, so those need no `plugins` entry; `@repometry/cli` has none. `@repometry/all` also carries `@repometry/advisories`, `@repometry/registry`, `@repometry/lint-oxlint`, `@repometry/lint-eslint`, `@repometry/lint-shellcheck` and `@repometry/lint-stylelint`, off until listed in `plugins`. To add a language to a smaller package, install its plugin next to Repometry and list it:

```sh
npm install --save-dev @repometry/cli @repometry/language-javascript @repometry/language-ruby
```

```json
{ "plugins": ["@repometry/language-javascript", "@repometry/language-ruby"] }
```

A listed plugin that is not installed is an error. Repometry never downloads or installs a plugin. See [Languages](native-languages.md).

## Commands

| Command | Options |
| --- | --- |
| `TARGET [REVISION \| BASE..[HEAD]]` | `--store`, `--config`, `--no-config`, `--port`, `--branch`, `--title`, `--concurrency`, `--exclude` |
| `analyze [REVISION \| BASE..[HEAD]]` | `--working-tree`, `--skip-saved`, `--concurrency N`, `--import FORMAT=PATH`, `--import-root DIR`, `--exclude PATTERN`, `--config FILE\|JSON`, `--no-config`, `--repo DIR\|URL`, `--store PATH\|git:REF` |
| `show REVISION\|DIGEST` | `--files`, `--repo`, `--store` |
| `history` | `--repo`, `--store` |
| `review BASE [HEAD]` | `--import`, `--exclude`, `--ci github\|none`, `--pull NUMBER`, `--markdown PATH`, `--config`, `--no-config`, `--repo` |
| `report [FORMAT[=PATH]]...` | `--source auto\|none\|ID[:SPEC]`, `--branch NAME`, `--title NAME`, `--config`, `--no-config`, `--repo`, `--store` |
| `view [TARGET]` | `--port PORT`, `--branch`, `--title`, `--config`, `--no-config`, `--store` |
| `projects [DIR]` | |
| `plugins` | `--config`, `--no-config`, `--repo` |
| `cache path\|clear` | |
| `store check` | `--repair`, `--from PATH\|git:REF`, `--repo`, `--store` |

`-C` is short for `--repo`. Every command takes `--help` (`-h`), and `repometry help COMMAND` prints the same. A command rejects an option it does not list. [Reading inspections](store.md#reading-inspections) covers `history` and `show`; [Checking a store](store.md#checking-a-store) covers `store check`.

## Repository targets

`--repo` (`-C`) and `view TARGET` accept a folder or a Git URL using HTTPS, SSH, or `user@host:path`. Git uses your configured credentials. Repometry updates a cached clone to the remote default branch and keeps its store in the clone's `.repometry/` by default. `--store` overrides that location. `cache clear` deletes the clones and their default stores, and the cached [registry metadata](#registry-metadata).

`repometry TARGET [REVISION | BASE..[HEAD]]` analyzes missing inspections and serves the live report. It defaults to `HEAD`. Use `./analyze` if a folder has the same name as a command. `view TARGET` serves saved inspections.

A cloned configuration can use bundled and installed plugins. To run a local plugin, pass a trusted `--config` path relative to your current folder. Import and report paths stay inside the clone.

## Analysis options

- `analyze` inspects `HEAD`, the `REVISION` you give, or with `--working-tree` the working directory. With hundreds of files to inspect, it spreads them over threads, up to one per core; each thread loads the configured plugins again. Process plugins run on the main thread.
- `analyze BASE..HEAD` inspects the first-parent commits of the range, oldest first. A base such as `HEAD~50` that reaches past the first commit starts the range at the beginning of history, so `HEAD~N..HEAD` inspects at most N commits. `--skip-saved` reuses a saved inspection when its effective profile and imports match. This covers source exclusions, ignore rules, parsers, plugin versions, options, scopes and imported contents. Reports made before the inspection key was recorded are re-inspected on first use. The repository shortcut uses this policy automatically. A range uses that commit's saved imported coverage, findings and SBOM evidence when present. A single-commit inspection does the same unless you supply replacement inputs. The report records the original inspection date under `appliedConfig.carriedImports`. Coverage carries forward the lines and counts measured by the original import. Supply the original files again to measure paths omitted before that save or to apply a new coverage classifier. A range runs in worker processes that each inspect a contiguous run of commits. The first worker starts alone. After each commit a worker reports its peak memory, and another worker starts only while the memory the system reports as available holds every running worker at the largest peak plus one more such worker and a quarter of a peak to spare. When the available memory falls below that quarter, a worker stops early and the others take over its commits. A new worker needs at least 25 commits; a worker that runs out takes half of the largest remaining run. A worker that dies fails its current commit with the reason, no new worker starts, and the others finish the rest; if none is left, the rest fail with the same reason. `--concurrency N` caps the workers; the default and the ceiling is the number of cores. The workers share the cores for file threads: a worker alone may use one per core; otherwise a commit gets the cores divided by the running workers, at most what the other workers' current commits leave.
- A slow run explains itself on stderr, as lines only. A phase that takes over 3 seconds is named, with counts every 5 seconds, and each line starts with the time since the command started, such as `[0:12] Inspecting 36,036 files.`. A command that took at least 3 seconds ends with one digest line, such as `Done in 2:14. Reading the files 3.1 s, inspecting 1:52, saving 9.4 s.`, or `Failed after 0:41. …` when it fails. For a range the digest adds the commits and the pace per minute, and sums the phase times of all workers.
- A range rejects `--import`, because an import describes one checkout. It skips the config's `imports` and says so on stderr.
- `--branch NAME` and `branch` only name the branch the report shows; they never select a commit. `--title NAME` sets the report title; the default is the repository folder name.
- A command-line option replaces its config key; the two never merge. This holds for `--import` and `imports`, `--exclude` and `exclude`, `--branch` and `branch`, `--source` and `source`, and the formats after `report` and `reports`.
- `--config FILE` reads another config file, and `--no-config` skips it; giving both is an error. A value that starts with `{` is the configuration itself, for example `--config '{"plugins": ["@repometry/advisories"]}'`; its relative plugin paths resolve against the current folder. Otherwise commands read `repometry.config.json` at the repository root, and `review` reads it from the merge base. A missing file means the defaults.
- A path on the command line (`--import`, `--store`, `--config`, `report FORMAT=PATH`) resolves against the current folder, or against `--repo DIR`. A path in the config resolves against the repository root. Paths in `imports` and `reports` must stay in the repository, symlinks resolved.

`--import FORMAT=PATH` and `imports` take these formats; repeat `--import` for each file. `--import-root DIR` resolves the paths inside scanner reports.

| Format | File |
| --- | --- |
| `lcov` | LCOV coverage |
| `go-cover` | Go coverprofile from `go test -coverprofile` |
| `cobertura` | Cobertura XML coverage; see [Importing coverage](native-languages.md#importing-coverage) |
| `sarif` | SARIF lint findings |
| `sarif-security` | SARIF security findings |
| `sarif-secrets` | SARIF secret findings |
| `eslint` | ESLint JSON output |
| `osv` | OSV-Scanner JSON output |
| `cyclonedx` | CycloneDX 1.4–1.6 JSON SBOM |
| `spdx` | SPDX 2.3 JSON SBOM |

## Configuration

`repometry.config.json` holds the options every run of a repository shares. Repometry rejects any key outside this table, and every error names the file and the path of the fault.

```json
{
  "$schema": "./node_modules/repometry/target/main/resources/report/json/config-v2.schema.json",
  "exclude": ["vendor/**"],
  "source": "github",
  "plugins": [
    "secrets",
    { "use": "./tools/long-lines.js", "options": { "maxLength": 100 }, "exclude": ["docs/**"] }
  ],
  "parsers": { "go": ["language-go"] },
  "components": [{ "name": "CLI", "include": ["src/cli/*"] }],
  "ignore": [
    { "category": "security", "path": ["**/test/**", "fixtures/**"], "reason": "Fixtures are insecure on purpose." }
  ],
  "imports": ["lcov=coverage/lcov.info"],
  "reports": ["html=public"],
  "branch": "main",
  "minCoverage": 80,
  "minLines": 20,
  "maxNewIssues": 0
}
```

| Key | Value | Meaning |
| --- | --- | --- |
| `$schema` | string | Editor hint: the [config schema](../packages/cli/src/main/resources/report/json/config-v2.schema.json), ID `urn:repometry:schema:config:2`. Repometry ignores it. |
| `exclude` | globs | Files no inspection contains. See [Scope](#scope). |
| `ignore` | rules | Findings, and coverage of files, an inspection does not count. See [Ignore rules](#ignore-rules). |
| `imports` | `FORMAT=PATH` list | Reports to import. See [Analysis options](#analysis-options). |
| `reports` | `FORMAT[=PATH]` list | What `report` writes when you give no format. |
| `branch` | string | The branch name a report shows. |
| `components` | components | File groups the report totals. See [Components](#components). |
| `minCoverage` | 0 to 100 | Lowest changed-line coverage `review` accepts. Default 80. |
| `minLines` | integer ≥ 0 | Measured changed lines from which `minCoverage` applies. Default 20. |
| `maxNewIssues` | integer ≥ 0 | Most new issues `review` accepts. Default 0. |
| `plugins` | references | Plugins to add or configure. See [Plugins](#plugins). |
| `parsers` | language ID to plugin IDs | Which plugin parses a language. See [Parsers](#parsers). |
| `source` | string | Where a report reads source files. See [Source](#source). |

## Plugins

`plugins` references plugins and passes them options; each plugin describes itself in its [manifest](plugins.md#the-manifest). An entry is a reference string, or an object:

| Key | Required | Meaning |
| --- | --- | --- |
| `use` | yes | The reference. |
| `options` | no | JSON data the plugin's `optionsSchema` accepts. A plugin without `optionsSchema` accepts none. |
| `include` | no | Globs that replace the plugin's file selection. `[]` selects no file. |
| `exclude` | no | Globs that replace the plugin's exclusions. `[]` removes none. |

```json
{
  "plugins": [
    "@repometry/language-kotlin",
    "docker:ghcr.io/acme/parser@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    { "use": "./tools/my-checks.js", "options": { "limit": 10 }, "exclude": ["legacy/**"] },
    { "use": "./tools/parser.json" },
    { "use": "secrets", "exclude": ["fixtures/**"] }
  ]
}
```

### References

Repometry reads `use` with the first row that fits.

| Form | Selects |
| --- | --- |
| `docker:<image>` | A Docker image the local daemon already has; Repometry never pulls it. Its `repometry.plugin` label holds the manifest. |
| Starts with `./`, `../` or `/` | A local file, relative to the config file's folder: `.js`, `.mjs` or `.cjs` is a JavaScript module, `.json` a [Docker manifest](process-plugins.md#the-manifest-file). Anything else is an error. |
| `npm:<package>` | An installed npm package, even one named like a built-in plugin ID. |
| A built-in plugin ID | That built-in plugin. |
| Anything else | An installed npm package, such as `@repometry/language-kotlin`. |

- A package resolves only from Repometry's own installation, including one that `npm exec` assembles. Nothing downloads during a run.
- The rest of the config names a plugin by the `id` that `repometry plugins` prints: `parsers`, `ignore[].plugin` and `source` take IDs.
- Plugin IDs are unique. Reusing the ID of a built-in plugin or an earlier entry is an error. List a built-in plugin to give it a scope or options; `licenses` takes [policy options](#license-checks).
- `report` reads `components`, `source`, `reports` and `branch`; `view` reads `components` and `branch`. Neither loads plugins.

The repository config chooses which code runs. On an untrusted checkout, run `analyze --no-config`. An inspection saves each plugin's options, so keep secrets out of `options`. See [Trust](plugins.md#trust).

### Dependency advisories

`@repometry/advisories` checks dependencies against [OSV](https://osv.dev/). It runs during `analyze` and `review` when it is installed and listed; reports read the stored results.

```sh
npm install --save-dev @repometry/advisories
```

```json
{ "plugins": [{ "use": "@repometry/advisories", "options": { "groups": ["prod"] } }] }
```

- `groups` limits the check to lockfile groups, such as npm's `prod` or Cargo's `dev-dependencies`. Dependencies without a group are still checked; the others count as unchecked. Omit `groups` to check all. Set `baseUrl` to use an OSV-compatible mirror. [Mirror configuration](network.md#mirrors) explains the URL and trust rules.
- The plugin ID is `advisories`, category `security`. Its one check, `vulnerable-dependency`, sits on the lockfile line of each affected package, with the advisory's severity as its level. It counts toward the Security grade.
- Only versioned Package URLs (type, name, version) leave the machine, and only for dependencies with evidence of a public registry origin, including npm, Yarn Berry, Cargo, uv, Bundler and Dart. Local paths, repository names, private registries, Git dependencies, workspace packages, SBOM entries and packages without that evidence stay local and count as unchecked.
- Results reflect OSV on the recorded check date. Each range worker reuses its queries across its commits. [Network access](network.md) lists the hosts and proxy settings.
- With no eligible dependency, Repometry records the reason and queries nothing. A failed query gives `Advisories not checked` with the reason, and the analysis is partial. Each OSV request has a 10-second limit. Each inspection allows 20 to 60 seconds in total, depending on how many query batches it needs.
- A static report includes the matching package names, versions and findings, so publish it only to its intended audience.

The report's Dependencies page has a Packages view and an Advisories view. An advisory row is named by its CVE alias, else its OSV ID, and shows level, CVSS score, affected packages, fixed versions, the chain that brought each package in, and a summary.

### Registry metadata

Most lockfiles record no license. `@repometry/registry` asks a registry or its configured mirror for the license, authors and publish date of the locked version. It runs during `analyze` and `review` when installed and listed. Set `options.mirrors` to override routes by ecosystem. [Mirror configuration](network.md#mirrors)

```sh
npm install --save-dev @repometry/registry
```

```json
{ "plugins": ["@repometry/registry"] }
```

| Ecosystem | Registry | Provides |
| --- | --- | --- |
| npm | `registry.npmjs.org` | license, authors |
| PyPI | `pypi.org` | license, authors, publish date |
| Cargo | `crates.io` | license, publisher, publish date |
| RubyGems | `rubygems.org` | license, authors, publish date |
| NuGet | `api.nuget.org` | license, authors, publish date |
| Composer | `repo.packagist.org` | license, authors, publish date |
| Hex | `hex.pm` | license, maintainers, publish date |
| Pub | `pub.dev` | authors, publish date |
| CRAN | `crandb.r-pkg.org` | license, authors, publish date |

NuGet requires a committed configuration that clears inherited sources and selects one eligible feed. Go, Gradle and Carton lockfiles lack sufficient origin evidence. [Registry origin rules](network.md#registry-origin-evidence)

- The plugin ID is `registry`, category `legal`. It has no check of its own: a registry license joins the dependency inventory, and the [license policy](#license-checks) judges it like any other. A license the lockfile declares or a local package holds wins. The dependency panel labels a registry license.
- Packages that get a registry license leave the `unverified-dependencies` count; the finding stays for the rest.
- Only package names and versions leave the machine. Eligible origins include Yarn classic, pnpm, Bun and Deno packages from `registry.npmjs.org` or `registry.yarnpkg.com`, Cargo packages from crates.io, Composer packages from Packagist, Mix packages from `hexpm`, uv packages from `pypi.org`, Bundler gems from `rubygems.org` alone, Pub packages from `pub.dev`, and `renv` packages from a CRAN repository on `cloud.r-project.org`, `cran.r-project.org` or `cran.rstudio.com`. Poetry, Pipenv, PDM, Go, Gradle and Carton lockfiles lack origin evidence. Rows from an explicitly configured mirror can be sent to that mirror when a committed input records the origin. Git, path and workspace packages stay local. [Network access](network.md) lists every host and the proxy settings.
- Both online plugins use the snapshot's `.yarnrc.yml` to resolve plain Yarn Berry `npm:` packages. The scoped `npmRegistryServer` takes precedence over the general setting, then Yarn defaults to `https://registry.yarnpkg.com`. The public hosts are `registry.yarnpkg.com` and `registry.npmjs.org`. Registry metadata can also use its configured npm mirror when the committed configuration names that origin. Repometry ignores machine settings and environment overrides, keeps ambiguous origins local, and records the source as `.yarnrc.yml` or `yarn default` in the inventory. [Yarn registry settings](https://yarnpkg.com/configuration/yarnrc#npmRegistryServer)
- Requests carry the User-Agent `repometry/<version>`, run eight at a time, and stop after 10 seconds each and 60 seconds in all; a failed request is retried once. Versions not resolved stay unknown and are counted, the analysis is partial with `Registry metadata not resolved for N dependencies` and the reason, and the next run continues.
- A published version's metadata does not change, so the machine cache keeps an answer per endpoint, ecosystem, name and version under `registry/` at the location printed by `repometry cache path`. Reports keep their registry records in the store. A second run, a later commit or another repository on the same machine asks only about versions it has not seen. A registry's "not found" is cached for a day. `repometry cache clear` deletes the cached metadata; a damaged cache file is fetched again.

### Linters

`@repometry/lint-oxlint`, `@repometry/lint-eslint`, `@repometry/lint-shellcheck` and `@repometry/lint-stylelint` run a linter during `analyze` and `review` when they are installed and listed. None installs or downloads the linter: each needs its executable on `PATH`, such as the project's `node_modules/.bin` under `npm exec`, and is [unavailable](plugins.md#requirements) without it while the rest of the inspection goes on.

```sh
npm install --save-dev @repometry/lint-oxlint oxlint
npx repometry analyze --config '{"plugins": ["@repometry/lint-oxlint"]}'
```

```json
{ "plugins": ["@repometry/lint-oxlint", "@repometry/lint-eslint", "@repometry/lint-shellcheck", "@repometry/lint-stylelint"] }
```

| Package | Plugin ID | Lints | Configuration |
| --- | --- | --- | --- |
| `@repometry/lint-oxlint` | `oxlint` | `.js`, `.mjs`, `.cjs`, `.jsx`, `.ts`, `.mts`, `.cts`, `.tsx`, `.vue`, `.astro` and `.svelte` files, from a copy of the inspected snapshot | `.oxlintrc.json`, `.oxlintrc.jsonc` and the root `.eslintignore` of the snapshot |
| `@repometry/lint-eslint` | `eslint` | The same files, from the inspected snapshot's file contents | The ESLint configuration on disk at the repository root |
| `@repometry/lint-shellcheck` | `shellcheck` | `.sh` and `.bash` files, as the Bash language claims them, from a copy of the inspected snapshot | `.shellcheckrc` and `shellcheckrc` files of the snapshot |
| `@repometry/lint-stylelint` | `stylelint` | `.css`, `.scss`, `.sass` and `.less` files, from the inspected snapshot's file contents | The Stylelint configuration and `.stylelintignore` on disk at the repository root |

- All are category `maintainability`. Each linter message becomes a `lint` finding with `tool` set to the plugin ID, `rule` to the rule as the linter names it, such as `eslint(no-debugger)` from oxlint, `@typescript-eslint/no-unused-vars` from ESLint, `SC2086` from ShellCheck or `color-no-invalid-hex` from Stylelint, and the linter's line range. Fixes and suggestions are not saved.
- An error is level `high` and a warning `medium`, as with `--import eslint=FILE`; ShellCheck's `info` and `style` are `low`, and any other severity is `unknown`. A file that oxlint or ESLint cannot parse gives one `parse-error` finding; ShellCheck names its parse errors with their own codes, such as `SC1073`, and Stylelint as `CssSyntaxError`. A Stylelint message drops the rule in parentheses at its end, and a Stylelint warning without a severity is an error, as Stylelint's own formatters print them.
- They take no options. They lint the files above that the inspection includes, after the top-level `exclude`; an entry's `include` replaces the files above and its `exclude` narrows them. To lint scripts without an extension, or the other syntaxes Stylelint is configured for, such as `.vue` or `.html` through a `customSyntax`, list them in the entry's `include`. An oxlint or ShellCheck entry `include` replaces the configuration files too, so list them in it.
- Each plugin saves its linter's version with the inspection, so upgrading the linter starts a new profile.
- A commit, a range or a working tree is linted from the inspected contents, not from the files on disk. oxlint and ShellCheck run in a temporary folder that holds the snapshot's files at their paths, so each commit uses its own configuration. An oxlint configuration that `extends` another file, or loads JavaScript plugins or `oxlint.config.ts`, does not reach that folder. ShellCheck looks for `.shellcheckrc` from each script's folder upwards, as it does in the repository, and falls back to the user's own `~/.shellcheckrc`; it reads as many scripts per run as one command line holds, and follows a `source` to a file it does not lint only where a `.shellcheckrc` sets `external-sources=true`.
- ESLint's and Stylelint's configurations are JavaScript or JSON that load plugins from `node_modules`, so they run from the repository root: every commit is linted with the configuration, plugins and other files on disk now. One Node.js process loads the package that the executable on `PATH` belongs to and lints each file's snapshot text, as `eslint --stdin --stdin-filename PATH` or `stylelint --stdin-filename PATH` would. ESLint 8.57.0 or later is required; ESLint picks the flat or the legacy configuration as its own command does, including `ESLINT_USE_FLAT_CONFIG`. Stylelint finds each file's configuration from its folder upwards. Files the configuration ignores give no finding.
- Running ESLint or Stylelint runs the repository's configuration, so `@repometry/lint-eslint` and `@repometry/lint-stylelint` are unavailable for a repository Repometry cloned from a URL. oxlint's and ShellCheck's configurations are data, so `@repometry/lint-oxlint` and `@repometry/lint-shellcheck` run on clones too.
- A run stops after 5 minutes or 64 MiB of output. A linter that cannot start, fails, times out or prints something other than its report leaves the analysis partial with a diagnostic such as `oxlint exited with code 1: Failed to parse oxlint configuration file at .oxlintrc.json.`; ESLint or Stylelint failing on one file, such as `No configuration provided` for a file no Stylelint configuration covers, gives a diagnostic for that file only. An invalid Stylelint rule option gives one diagnostic.

## License checks

The built-in `licenses` plugin reads dependency inventories from lockfiles.

- npm (lockfile v2 or v3), Composer and R `renv` record license declarations. Where a lockfile records relationships, a denied license shows the chain that brought the package in.
- Yarn (classic and Berry), pnpm, Bun (`bun.lock`) and Deno supply the inventory, the dependency links and, from the lockfile or its `package.json` files, npm's `dev`, `optional` and `peer` groups. They record no licenses; import an SBOM, or list [`@repometry/registry`](#registry-metadata), to check them.
- Cargo, Go, Bundler, Poetry, uv, Pipenv, Gradle, NuGet, SwiftPM, Pub, Mix, Terraform, Carton, PDM and Conan supply the inventory and native group names. Go needs both `go.mod` and `go.sum`; source lines come from `go.mod`.
- For those ecosystems, Repometry reads licenses from locally installed packages. It never runs a package manager or downloads. Without evidence, the report gives one finding per lockfile, with a count and how to supply it.

| Lockfile | Local evidence | Populate with |
| --- | --- | --- |
| Go | License files in the module cache; the cache checksum must match `go.sum`. | `go mod download` |
| Cargo | `Cargo.toml` and license files in the registry source cache under `CARGO_HOME` or `~/.cargo`; the cached `.crate` must match a listed checksum. | `cargo fetch` |
| Poetry, uv, Pipenv, PDM | `METADATA` and license files in the lockfile folder's `.venv` or `venv`, then `VIRTUAL_ENV`; name and version must match. | `poetry install`, `uv sync`, `pipenv sync`, `pdm sync` |
| Gradle | The exact version's POM in the Gradle cache or `~/.m2/repository`; SPDX IDs and known license names or URLs. | `gradle dependencies` or the build |
| NuGet | `.nuspec` and license files in `NUGET_PACKAGES` or `~/.nuget/packages`; the cached `.nupkg` must match a listed `contentHash`. | `dotnet restore` |
| Bundler | Literal `.gemspec` metadata or bundled license text of the exact platform variant; the cached `.gem` must match a recorded SHA-256. | `bundle install` |
| Pub | License files in `PUB_CACHE` for `https://pub.dev` packages; Pub's cached SHA-256 must match a recorded hash. | `dart pub get` |
| Hex | `hex_metadata.config` and license files under `deps/`, by install alias; the cached tarball must match a recorded outer SHA-256. | `mix deps.get` |
| SwiftPM | License files under `.build/checkouts` for Git pins matching a detached checkout `HEAD`. | `swift package resolve` |

- Install packages from the sources that produced the lockfile. A matching checksum proves the archive; the extracted store, including Python wheel metadata, stays trusted local input.
- Limits: 1 MiB per metadata or license file, 128 MiB per hashed archive, 64 MiB per lockfile or SBOM. Declarations over 256 characters are flagged.
- The dependency panel labels local declarations and licenses identified from files.
- For RubyGems and Hex license lists without an explicit choice, every listed license must pass.
- An imported CycloneDX or SPDX SBOM replaces the lockfiles for that run: `repometry analyze --import cyclonedx=bom.json`.

Set the policy on a `licenses` entry:

```json
{
  "plugins": [
    {
      "use": "licenses",
      "options": {
        "policy": "permissive",
        "allow": ["MPL-2.0"],
        "deny": ["ISC"],
        "exceptions": [{ "package": "internal-library@1.2.3", "reason": "Approved for this release" }]
      }
    }
  ]
}
```

| `policy` | Passes |
| --- | --- |
| `open-source` (default) | By the bundled SPDX list's OSI and FSF flags and Repometry's license classes. |
| `permissive` | Permissive and public-domain classes. A known license without a class is flagged for review. |
| `weak-copyleft` | `permissive` plus the weak-copyleft class. A known license without a class is flagged for review. |
| `osi-approved` | Licenses with the SPDX OSI approval flag. Rejects `allow`. |

- `allow` and `deny` take SPDX IDs and override the preset. No preset accepts a source-available license in `allow`.
- Source-available and proprietary declarations need an exception. `exceptions[].package` is a name or an exact `name@version`, and `reason` is required.
- Every recorded dependency is checked; the report carries each lockfile's groups so you can filter findings by them. The former `dev` option is removed.

`review` reports a low `license-changed` finding when a dependency already in the base declares another license on the changed lines. It names both declarations and counts as a new issue.

### Project license

The `project-license` check reads the license texts of the repository root and of declared workspace packages.

- Each package uses its nearest license file, such as `LICENSE.MIT`, `LICENSE-APACHE` or `COPYING.LESSER`, or a [REUSE](https://reuse.software/spec/) `LICENSES/` folder. Third-party lists, license headers and notices do not count.
- A public npm root package needs a license file even when `package.json` has no `license`. A private npm package may omit its declaration. An npm or Composer manifest can name its license document.
- Declarations are read from npm and Composer JSON, and from plain SPDX strings in Cargo and pyproject TOML and in Ruby gemspecs.
- It reports a missing license file and a declaration that disagrees with the identified text. An unidentified text is recorded as unknown evidence. Matching follows the [SPDX guidelines](https://spdx.github.io/spdx-spec/v2.2.2/license-matching-guidelines-and-templates/) and tolerates common headings, copyright preambles and the Apache appendix example.

### Notices

The `notices` check looks for binary artifacts and vendored source in `vendor`, `third_party` and `third-party`. It skips Gradle and Maven wrappers, binary test fixtures and vendor folders that Go, Composer, Bundler or Mix manage. A binary is covered by a license beside it or in an ancestor folder, a vendored file by one up to its vendor root, a package by its REUSE `LICENSES/` folder, and a minified file by its license banner. Each folder with uncovered binaries and each uncovered vendor component gets a low `unlicensed-vendored-code` finding.

## Scope

- The top-level `exclude` bounds every inspection: no plugin sees a file it removes. `--exclude` replaces it for one run. Repometry also leaves out the paths in [Debt ratio and grades](metrics.md#debt-ratio-and-grades).
- On a plugin entry, `include` and `exclude` replace the plugin's own selection and exclusions within that boundary. Without any `include`, a plugin works on every file it can read.
- A language plugin's `languages[].include` globs decide each file's language. An entry `include` on a plugin with one language applies that language to every selected file.

Globs in `exclude`, `ignore[].path` and plugin `include` and `exclude`:

- are relative to the repository root, use `/`, and have no leading `/`, drive letter, backslash, empty segment, `.` or `..` segment; a leading `./` is removed;
- `*` matches within one segment, `**` any number of segments, `{a,b}` either alternative;
- a glob that matches a folder matches everything below it.

`components[].include` differs: its `*` also matches `/`.

## Ignore rules

An `ignore` rule keeps findings out of the counts, or files out of the coverage totals. It applies where every key it gives matches; the first matching rule wins.

```json
{
  "ignore": [
    { "category": "security", "path": ["**/test/**", "fixtures/**"], "reason": "Fixtures are insecure on purpose." },
    { "plugin": "js-security", "check": "weak-hash", "path": "tools/**", "reason": "Git object IDs are SHA-1." },
    { "check": "vulnerable-dependency", "anchor": "CVE-2026-13149", "reason": "Only reached by the build script." },
    { "category": "coverage", "path": "generated/**", "reason": "Generated code has no tests." }
  ]
}
```

| Key | Matches |
| --- | --- |
| `category` | `maintainability` (saved categories `structure`, `duplication`, `lint`), `security` (`security`, `dependency`, `secret`, `infrastructure`), `legal`, or `coverage` (files, not findings). |
| `plugin` | The reporting plugin's ID; for an imported finding, the scanner that wrote the report. |
| `check` | A check ID, in any plugin unless `plugin` is given. |
| `path` | One glob, or a nonempty list of globs. |
| `anchor` | What a finding is about, matched exactly, or a nonempty list: an advisory's CVE or OSV ID, a dependency name for a license finding, a function name. The issue's Ignore rule panel shows it. |
| `reason` | Required. Not a selector; saved with the ignored findings. |

Give at least one of `category`, `plugin`, `check`, `path` and `anchor`.

An ignored finding leaves the active findings, the technical debt and the `review` gate. The report keeps it under `ignoredFindings`, with the rule's zero-based index as `matchedRule`; the applied configuration keeps every rule as `findingIgnore`.

A `coverage` rule removes the matching files from repository and changed-line coverage, and nothing else. It needs `path`, rejects `check`, and takes `plugin` only as `lcov`.

## Source

`source` and `report --source` choose where an exported report reads source files. Pass `--source` to `view` or to repository shorthand to select the provider for a live report.

| Value | Meaning |
| --- | --- |
| `auto` | Default. Detect the host from CI variables and Git remotes. |
| `none` | No source files. |
| `ID` or `ID:SPEC` | Built-in source plugin `github`, `gitlab` or `local`; `SPEC` names the repository, as in `github:OWNER/REPO`. |

A local `view` reads source from the local Git repository by default. A remote view uses the configured provider or detects the GitLab.com or GitHub.com remote.

## Report and view

`repometry report [FORMAT[=PATH]]...` writes reports from saved inspections: the given formats, else `reports`, else `html`. Each format needs its own path.

Source links for `gitlab.com` follow its HTTPS or SSH remote. For self-managed GitLab, select the provider with `repometry <repository-url> --source gitlab`. If the SSH endpoint differs from the web address, use `--source gitlab:https://host/group/project`. GitLab CI can supply the web address through `CI_SERVER_URL` and `CI_PROJECT_PATH`.

| Format | Default path | Writes |
| --- | --- | --- |
| `html` | `.repometry/report/html` | A static report: `index.html`, viewer files, `summary.json`, data files and five badges. |
| `json` | `.repometry/report/summary.json` | The summary of every saved commit. |
| `codequality` | `gl-code-quality.json` | Findings with a source path and line, in the GitLab Code Quality format. Uses the inspection for the checkout’s HEAD, or the latest saved commit when the store is opened outside a repository. |

`report html=DIR` writes into a missing or empty folder, or over an earlier export, which lists its files in `export-files.json`. It replaces those files and removes ones it no longer writes, but keeps the data under `details/` and `dependencies/` so an open tab keeps working. Any other file in the folder stops it with `Choose an empty viewer directory or an existing Repometry export` or `Use a dedicated viewer destination containing only Repometry export files`.

`repometry view [TARGET]` serves the report on localhost until you stop it, on `--port PORT` or a free port. `TARGET`, the current folder by default, is one of:

- a folder that `report html` wrote, served as it is;
- a repository, whose `.repometry/` store, or the `--store` one, builds the report;
- a store folder, which holds `commits/`.

### Digest

The Repo card of the Overview describes the repository.

- The repository link comes from `source`. A report without a forge page, such as `view` or `--source none`, has none.
- The description and keywords come from the root project manifest; [Exported inspection details](store.md#exported-inspection-details) lists the manifests.
- The license is the one `project-license` identified in the root license file.
- The commit count covers the commits the inspected commit reaches, itself included. The contributor count is their distinct authors after `.mailmap`; the report holds only the number. `report` and `view` read both from Git, so a shallow clone or a report built outside the repository has no counts.

## Review

`repometry review BASE [HEAD]` inspects the merge base of `BASE` and `HEAD`, and `HEAD` (default: the checked-out commit), in a temporary store, and saves nothing. Both use the merge base's config unless you pass `--config` or `--no-config`. Package plugins load from the Repometry installation; a local plugin file loads only from a trusted config given with `--config`. [Pull requests](ci.md#pull-requests) explains the result.

| Option | Effect |
| --- | --- |
| `--import FORMAT=PATH` | Coverage of `HEAD`: `lcov`, `go-cover` or `cobertura`. Scanner reports and SBOMs are an error here; from `imports`, they are skipped with a note on stderr. |
| `--ci github` | Annotations on the changed lines, and the Markdown result in the run summary. Needs `GITHUB_STEP_SUMMARY` and reads the pull request number from the event. Default `none`. |
| `--pull NUMBER` | Names the pull request in the result. |
| `--markdown PATH` | Also writes the result as Markdown, the text for a pull request comment. |

`minCoverage` applies once `minLines` changed lines are measured. Without a coverage import, Coverage says `not imported` and its gate is skipped.

## The plugins command

`repometry plugins` prints the built-in and configured plugins as JSON. It reads each manifest and checks `requires`, but does not call `create` or run a container. For a `docker:` reference, or a `.json` manifest whose image is a tag, it asks the Docker daemon for the image ID.

The output has schema `urn:repometry:schema:plugin-list:2`:

| Key | Value |
| --- | --- |
| `schema` | The schema ID. |
| `distribution` | `cli`, `repometry` or `all`. |
| `plugins` | One object per plugin; see below. |
| `importers` | Formats `--import` takes. |
| `reporters` | Formats `report` writes. |
| `ci` | Providers `review --ci` takes. |
| `stores` | Store types. |
| `missingLanguagePlugins` | Languages of files at `HEAD` that have a `@repometry/language-*` package but no configured parser, each with `language`, `files` and `packages`. Empty outside a Git repository. |

`analyze` prints the same hint on stderr, such as `Ruby: 3 files have no configured parser. Install @repometry/language-ruby next to Repometry (npm install -D @repometry/language-ruby) and add it to plugins in repometry.config.json.`

A plugin object omits keys without a value:

| Key | Value |
| --- | --- |
| `id`, `version` | The plugin ID and version. |
| `versionSource` | `built-in`, `manifest`, `package.json` or `default`. |
| `category` | `language`, `source`, `maintainability`, `coverage`, `security` or `legal`. |
| `use` | The reference as written in the config; a built-in plugin's ID. |
| `available` | `true` when the requirements are met. |
| `reason` | Why the plugin is unavailable. |
| `include`, `exclude` | The entry's globs, else the manifest's. |
| `languages` | For a language plugin: `id`, `label`, `color`, `include` and `measures` of each language. |
| `checks`, `optionsSchema`, `requires` | As the manifest declares them. |

## Components

Components group files so the report totals each group. Only the `components` key defines them; `.repometry/components.json` has no effect.

```json
{
  "components": [
    { "name": "Core", "include": ["src/core/*"], "description": "Domain logic" },
    { "name": "CI", "include": [".github/workflows/*.yaml", "Dockerfile"] }
  ]
}
```

- `name`: 1 to 100 characters, not blank, trimmed, unique.
- `include`: one or more paths relative to the repository root, with no leading `/`, drive letter, backslash, empty segment, `.` or `..` segment. `*` matches any characters, `/` included, so `src/core/*` holds everything below that folder. A pattern without `*` matches one path. Repeats count once.
- `description`: optional string.

Components apply when `report` or `view` runs, so changing them needs no new analysis. The Metrics page groups and filters by component.

## Parsers

`parsers` maps a language ID to an ordered list of plugin IDs that may parse it.

- A language one plugin provides needs no entry. A language several plugins provide needs one, or the run stops with an error that names them.
- The first available listed plugin parses the language for the whole run. A later one is used only when an earlier one's `requires` are not met; built-in parsers are always available.
- A parser that fails on a file is not replaced by the next one.
- When no listed plugin is available, the files stay in scope unparsed, and the report records why.
- The chosen plugin's language definition applies: `include` globs, label, colour, syntax and measures.

This keeps the bundled JavaScript parser over a plugin that also provides it, and prefers `my-parser` for Go with the built-in one as fallback:

```json
{ "parsers": { "javascript": ["babel-syntax"], "go": ["my-parser", "language-go"] } }
```

`repometry plugins` and the report's applied configuration list each language under the plugin that parses it; a plugin that parses none of its languages stays listed without them. The library's `inspect`, review and diff coverage requests take the same `parsers` field; their messages start with `parsers` instead of `Config`.

## Configuration errors

An error from the config file starts with `repometry: <file>: `, omitted below. Without a file, as in a library call, it starts with `Config `. `<n>` is a zero-based index.

### Keys and values

| Message | Cause |
| --- | --- |
| `must be an object` | The file is JSON but not an object. |
| `/<key> is not a supported field` | An unknown key. |
| `sources is renamed. Write source.` | |
| `<key> must be a nonempty string` | `$schema`, `source` or `branch`. |
| `<key> must be a string list` | `imports` or `reports`. |
| `minCoverage must be a number from 0 to 100` | |
| `<key> must be a non-negative integer` | `minLines` or `maxNewIssues`. |
| `Profile exclude must be an array of repository-relative paths or globs` | |
| `Profile exclude/<n> must be a string`, `Profile exclude/<n> must be a repository-relative path or glob. Received "<glob>".` | See the [glob rules](#scope). |
| `Unknown source provider: <id>. Choose github, gitlab, local.` | `source` or `--source`. |
| `Cannot locate source files for <id>. Name the repository as <id>:OWNER/REPO.` | Give `ID:SPEC`. |
| `--sources is not an option of report. Did you mean --source?` | |
| `Choose --config or --no-config` | Both were given. |

### Plugins

| Message | Cause and fix |
| --- | --- |
| `plugins must be an array` | |
| `plugins/<n> must be a nonempty plugin reference` | An empty string. |
| `plugins/<n> must be a reference string or an object with use, options, include and exclude` | No `use`, or another key. |
| `plugins/<n>/use must be a nonempty plugin reference` | |
| `plugins/<n> describes a plugin inline. Move it into a manifest file and reference it with { "use": "./plugin.json" }.` | The entry has `id`, `image` or `command`. Write a [Docker manifest](process-plugins.md#the-manifest-file). |
| `plugins/<n>/options must be JSON data` | |
| `plugins/<n>/options is not accepted by this plugin` | The plugin has no `optionsSchema`. |
| `plugins/<n>/options<path> <problem>` | The options break `optionsSchema`, as in `plugins/0/options/maxLength must be >= 20`. |
| `plugins/<n>/include must be an array of repository-relative paths or globs`, `plugins/<n>/include/<m> must be a string`, `plugins/<n>/include/<m> must be a repository-relative path or glob. Received "<glob>".` | See the [glob rules](#scope). The same exist for `exclude`. |
| `plugins/<n> could not resolve npm package <name> from Repometry at <folder>` | Install the package next to Repometry. |
| `plugins/<n> must name an installed npm package` | |
| `plugins/<n> must reference a JavaScript module or a Docker manifest JSON file` | A path not ending in `.js`, `.mjs`, `.cjs` or `.json`. |
| `plugins/<n> could not load its JavaScript plugin: <reason>` | Node.js's reason. |
| `plugins/<n>/manifest could not read <path>` | The `.json` manifest is missing or not JSON. |
| `plugins/<n> requires Docker on PATH to read its image manifest` | |
| `plugins/<n> could not inspect local Docker image <image>` | The daemon lacks the image; Repometry never pulls. |
| `plugins/<n> is missing the repometry.plugin image label` | |
| `plugins/<n> has an invalid JSON repometry.plugin image label` | |
| `plugins/<n> plugin <id> from <use> duplicates <earlier>` | Two entries, or an entry and a built-in plugin (`<id> (built-in)`), share an ID. |

[Write a plugin](plugins.md#errors) lists manifest errors.

### Ignore rules and components

| Message | Cause |
| --- | --- |
| `ignore must be an array` | |
| `ignore/<n> must be an object` | |
| `ignore/<n>/tool is renamed. Write plugin.` | |
| `ignore/<n>/rule is renamed. Write check.` | |
| `ignore/<n> accepts category, plugin, check, path, anchor and reason` | |
| `ignore/<n>/reason is required` | |
| `ignore/<n> needs at least one of category, plugin, check, path or anchor` | |
| `ignore/<n>/category must be maintainability, coverage, security or legal` | |
| `ignore/<n>/plugin must name a plugin or the reporter named in an imported finding` | Not a nonblank one-line string. |
| `ignore/<n>/check must name a check` | Not a nonblank one-line string. |
| `ignore/<n>/reason must give a reason` | Not a nonblank one-line string. |
| `ignore/<n>/path must be a glob or a nonempty list of globs` | |
| `ignore/<n>/path must use repository-relative globs` | See the [glob rules](#scope). |
| `ignore/<n>/path is required for coverage to identify the files to exclude` | |
| `ignore/<n>/check is unavailable for coverage because coverage has no findings` | |
| `ignore/<n>/plugin must be lcov for coverage` | |
| `components must be an array` | |
| `components/<n> must be an object` | |
| `components/<n>/pathGlobs is renamed. Write include.` | |
| `components/<n>/<key> is not a supported field` | Only `name`, `include` and `description`. |
| `components/<n>/name must be between 1 and 100 characters` | |
| `components/<n>/name duplicates <name>` | |
| `components/<n>/include must specify repository-relative include globs` | Empty, or a pattern breaks the rules. |
| `components/<n>/description must be a string` | |

### Parsers

| Message | Cause |
| --- | --- |
| `parsers must map language IDs to lists of plugin IDs` | Not an object. |
| `parsers/<language> must use a language ID` | A language ID is lowercase letters, digits and `-`, starting with a letter. |
| `parsers/<language> must be a nonempty list of unique plugin IDs` | |
| `parsers/<language> names an unknown language` | No plugin provides it. |
| `parsers/<language>/<n> names unknown plugin <id>; <language> is provided by <a>, <b>` | As in `parsers/go/0 names unknown plugin go-ast; go is provided by language-go`. |
| `parsers/<language>/<n> names plugin <id>, which does not provide <language>; <language> is provided by <a>, <b>` | |
| `parsers/<language> is required to choose among <a>, <b>` | Several plugins provide the language. |
| `Parsers <a> and <b> both include <path>` | Two chosen parsers claim one file for different languages. Narrow one plugin's `include`. |

## Exit codes

| Command | 0 | 2 | 3 | 130 | 1 |
| --- | --- | --- | --- | --- | --- |
| `analyze` | Complete. | Partial, or a range had a failed or partial commit. | | A range was interrupted. | Could not run. |
| `review` | Passed. | A measurement it needs is missing on the head. | Failed. | | Could not run. |
| `store check` | No problems. | | Problems found. | | Could not run. |
| `show`, `history`, `report`, `view`, `projects`, `plugins`, `cache` | Succeeded. | | | | Failed. |

Bad usage, such as an unknown option, exits with 1. `view` exits with 130 when you stop it with Ctrl-C.

## Environment variables

| Variable | Effect |
| --- | --- |
| `REPOMETRY_CACHE_DIR` | Replaces the system cache folder that `repometry cache path` prints. |
| `REPOMETRY_DEBUG` | With `1`, the errors for a folder that is not a Git repository and a revision that is not a commit include Git's message. |
| `GOMODCACHE`, `GOPATH`, `CARGO_HOME`, `VIRTUAL_ENV`, `GRADLE_USER_HOME`, `NUGET_PACKAGES`, `GEM_HOME`, `GEM_PATH`, `BUNDLE_PATH`, `PUB_CACHE`, `HEX_HOME`, `MIX_XDG`, `XDG_CACHE_HOME` | Package stores for [license checks](#license-checks). |
| `GITHUB_STEP_SUMMARY`, `GITHUB_EVENT_PATH`, `GITHUB_WORKSPACE` | Read by `review --ci github`; GitHub Actions sets them. |

## Projects index

`repometry projects [DIR]` writes an index page into `DIR`, the current folder by default. Each subfolder with an `index.html` and a valid `summary.json`, as `report html=DIR/NAME` writes them, becomes an entry.

```sh
repometry report html=sites/app --store .repometry
repometry projects sites
```
