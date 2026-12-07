# Network access

Once installed, Repometry works offline. Use the installed `repometry` command when disconnected. It makes these requests only when you ask for them:

| When | Host | Sends |
| --- | --- | --- |
| You list `@repometry/advisories` | `api.osv.dev` | Package names and versions |
| You list `@repometry/advisories` and have Go modules | `osv-vulnerabilities.storage.googleapis.com` | No project data |
| You list `@repometry/registry` | The package registries below | Package names and versions |
| You pass a Git URL | That Git host | Git's own requests |

Only packages from a public registry are sent to `api.osv.dev`. Go modules are checked on this machine against the [Go database](#go-database).

The registries are `registry.npmjs.org`, `pypi.org`, `crates.io`, `rubygems.org`, `api.nuget.org`, `repo.packagist.org`, `hex.pm`, `pub.dev` and `crandb.r-pkg.org`. Packages from other registries stay local, unless you set one as a [mirror](#mirrors). A JavaScript plugin of your own can make any request.

An HTML export can select GitHub or GitLab from CI or Git remote metadata. The reader’s browser sends the commit and file path to that forge when opening a source file. Use `--source none` to disable those requests.

## Publishing from CI

| Output | Destination | What it contains |
| --- | --- | --- |
| HTML export | GitHub Pages or GitLab Pages | Commit titles and author names, file paths, findings and dependency data |
| Inspection store | The `repometry` branch on the forge | Full saved inspections and history |
| Review | GitHub annotations, summary and PR comment, or GitLab Code Quality, Markdown artifact and optional MR note | Findings and coverage for the change. GitLab’s history job also uploads Code Quality from the store. |

Check who can read each destination before enabling the [CI templates](ci.md). `--source none` disables source loading while leaving the exported data available to report readers.

## Go database

The Go database is OSV's export of Go advisories, a zip of about 13 MB. Repometry downloads it only when the project has Go modules, at most once per `maxAgeMinutes`. Each download prints one line on stderr. After that, a conditional request checks whether the copy is still current.

The copy stays in `Go` inside `cacheDir`, or in `mirrors/<digest>/Go` for another URL. Set these keys under `goDatabase` in the `@repometry/advisories` options:

| Key | Default | Meaning |
| --- | --- | --- |
| `url` | `https://osv-vulnerabilities.storage.googleapis.com/Go/all.zip` | Where the zip comes from |
| `cacheDir` | `advisories` in the Repometry cache, which `REPOMETRY_CACHE_DIR` sets | Where the copy is kept. A relative path starts at the repository root. |
| `maxAgeMinutes` | `60` | How long a copy is used without a request. `0` checks it on every run. |
| `maxSizeMiB` | `64` | The largest download accepted |

```json
{
  "plugins": [
    { "use": "@repometry/advisories", "options": { "goDatabase": { "cacheDir": ".cache/osv", "maxAgeMinutes": 1440 } } }
  ]
}
```

## Mirrors

```json
{
  "plugins": [
    { "use": "@repometry/advisories", "options": {
      "baseUrl": "https://mirror.example/osv",
      "goDatabase": { "url": "https://mirror.example/osv/Go/all.zip" }
    } },
    { "use": "@repometry/registry", "options": { "mirrors": { "npm": "https://mirror.example/npm" } } }
  ]
}
```

`baseUrl` serves the OSV API under `v1/`. `goDatabase.url` names the Go database's zip, so a setup without internet access sets both.

The `mirrors` keys are `npm`, `pypi`, `cargo`, `rubygems`, `nuget`, `composer`, `hex`, `pub` and `cran`.

Successful registry lookups and the Go database remain in the local cache, with separate directories for each mirror. For a private mirror on a shared runner, set `REPOMETRY_CACHE_DIR` to a job-owned directory and remove that directory at the end of the job.

## Proxy

```sh
export NODE_USE_ENV_PROXY=1
export HTTPS_PROXY=http://proxy.example:3128
export NODE_EXTRA_CA_CERTS=/path/to/ca.pem   # if the proxy inspects TLS
```

Git uses its own proxy settings.
