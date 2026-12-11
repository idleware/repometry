# Commands and configuration

`repometry help COMMAND` lists every option.

## Analyze

```sh
repometry analyze                              # HEAD
repometry analyze --working-tree               # uncommitted changes too
repometry analyze HEAD~50..HEAD --skip-saved   # history, only what is missing or out of date
```

Inspections are saved in `.repometry/`. `repometry TARGET` takes a folder or a Git URL, inspects what is missing and serves the report. An analysis range exits with 1 when every commit fails, and with 2 for a partial result.

Use an HTTPS or SSH clone URL for a remote repository, including GitLab Self-Managed. Set up Git credentials for private repositories before running Repometry.

## Import results

Add coverage, scanner results or an SBOM with `--import FORMAT=PATH`. Repeat it for each file. A range takes no imports. An SBOM can be up to 64 MiB.

| Format | File |
| --- | --- |
| `lcov`, `cobertura`, `go-cover`, `jacoco`, `simplecov` | Coverage |
| `sarif`, `sarif-security`, `sarif-secrets`, `eslint`, `osv` | Scanner results |
| `cyclonedx`, `spdx` | SBOM, in JSON |

JaCoCo reports name files by package, so Repometry matches each one to the single repository path that ends with it. Two matching paths are an error, and a file with no match is reported as unresolved. JaCoCo counts instructions, not runs, so a JaCoCo line hit means only that the line ran.

Use `--import simplecov=coverage/.resultset.json` to import Ruby line coverage, with the highest hit count per line across commands.

## View and export

```sh
repometry view                  # serve the report locally
repometry report html=public    # a static site with badges
repometry report json           # the repository summary
repometry report codequality    # GitLab Code Quality
```

With no explicit path, `report html`, `report json`, and `report codequality` write to the repository’s `.repometry/report/` directory as `html/`, `summary.json`, and `gl-code-quality.json`, respectively. To choose another location, use `FORMAT=PATH`.

A static report loads source files from GitHub or GitLab in the reader's browser. `--source none` leaves them out.

## Review a change

`review` accepts `BASE [HEAD]` or `BASE..[HEAD]`. By default it fails on any new or worsened issue on a changed line. Add `--import lcov=coverage/lcov.info` to check coverage. The default coverage gate requires 80% once at least 20 changed lines are measured.

Add `--html` to see the result as a report of the changed files. The viewer opens source files from the local clone.

```sh
repometry review origin/main --html .repometry/review
repometry view .repometry/review
```

To check every push, save this as `.git/hooks/pre-push` and make it executable. A failed review stops the push and opens the report.

```sh
#!/bin/sh
repometry review origin/main --html .repometry/review
status=$?
[ "$status" -eq 3 ] && repometry view .repometry/review
exit "$status"
```

## Configuration

`repometry.config.json` in the repository root holds the options every run shares. A command-line option replaces its key.

```json
{
  "exclude": ["vendor/**"],
  "imports": ["lcov=coverage/lcov.info"],
  "plugins": ["@repometry/advisories"],
  "ignore": [{ "category": "security", "path": "test/**", "reason": "Fixtures are insecure on purpose." }],
  "minCoverage": 80
}
```

| Key | Meaning |
| --- | --- |
| `exclude` | Files to leave out |
| `imports` | Files to import, as `FORMAT=PATH` |
| `ignore` | Issues that don't count. See [Ignore rules](#ignore-rules) |
| `plugins` | Plugins to add or configure. See [Plugins](#plugins) |
| `parsers` | Which plugin parses a language, when several can: `{ "go": ["my-parser", "language-go"] }` |
| `components` | Named file groups with their own totals: `[{ "name": "Core", "include": ["src/core/*"] }]` |
| `source`, `branch`, `reports` | Defaults for `report` |
| `minCoverage`, `minLines`, `maxNewIssues` | Limits for `review`: 80%, from 20 measured lines, and 0 |

Globs are relative to the repository root. `*` stays within a folder and `**` crosses folders. In `components`, `*` crosses them too.

## Ignore rules

A rule needs a `reason` and at least one of `category`, `plugin`, `check`, `path` and `anchor`, which names what an issue is about, such as a CVE or a package. All given keys must match. `plugin` is the plugin ID that `repometry plugins` lists, such as `zizmor`, or the scanner named in an imported result. **Ignore rule** on an issue in the report gives you the entry to copy.

The categories are `maintainability`, `security`, `legal` and `coverage`. A `coverage` rule leaves files out of the coverage totals.

## Plugins

`@repometry/all` includes these plugins. With another package, install them next to Repometry. They run only when listed in `plugins`. With npx, run `npx @repometry/all analyze`, or name each plugin: `npx -p repometry -p @repometry/advisories repometry analyze`.

| Plugin | Adds | Needs |
| --- | --- | --- |
| `@repometry/advisories` | Known vulnerabilities in dependencies | [Network](network.md) |
| `@repometry/registry` | Missing licenses and authors of dependencies | [Network](network.md) |
| `@repometry/actions-security` | Pinning, injection and permission issues in GitHub Actions workflows | — |
| `@repometry/dockerfile` | Security issues in Dockerfiles | — |
| `@repometry/lint-oxlint`, `-eslint`, `-shellcheck`, `-stylelint` | Linter findings | The linter on `PATH` |
| `@repometry/lint-actionlint` | GitHub Actions workflow errors | The checker on `PATH` |
| `@repometry/lint-zizmor` | Security issues in GitHub Actions workflows | The checker on `PATH` |

`@repometry/actions-security` and `@repometry/lint-zizmor` both report unpinned actions. List one of them.

An entry can also be an object with `use`, `options`, `include` and `exclude`. You can [write your own](plugins.md). The limits of the built-in checks are [options too](metrics.md#maintainability).

The config decides which code runs. Use `--no-config` on a checkout you don't trust.

## License checks

Repometry checks the dependencies in these lockfiles: npm, Yarn, pnpm, Bun, Deno, Composer, Cargo, Go, Bundler, Poetry, uv, Pipenv, PDM, Gradle, NuGet, SwiftPM, Pub, Mix, Terraform, Carton, Conan and renv.

Many lockfiles record no licenses. Install the dependencies first so Repometry can read them from disk, list `@repometry/registry`, or import an SBOM.

By default every open source license passes. Choose another policy on the `licenses` plugin:

```json
{
  "plugins": [{
    "use": "licenses",
    "options": {
      "policy": "permissive",
      "allow": ["MPL-2.0"],
      "exceptions": [{ "package": "internal-library", "reason": "Ours" }]
    }
  }]
}
```

The policies are `open-source`, `osi-approved`, `weak-copyleft` and `permissive`. `deny` rejects a license the policy would pass.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success |
| 1 | The command could not run |
| 2 | Partial: something could not be measured |
| 3 | `review` failed, or `store check` found problems |
| 130 | Interrupted |
