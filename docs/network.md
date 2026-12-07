# Network access

Once installed, Repometry works offline. Use the installed `repometry` command when disconnected. It makes these requests only when you ask for them:

| When | Host | Sends |
| --- | --- | --- |
| You list `@repometry/advisories` | `api.osv.dev` | Package names and versions |
| You list `@repometry/registry` | The package registries below | Package names and versions |
| You pass a Git URL | That Git host | Git's own requests |

Only packages from a public registry are sent. Go modules are never sent, because a module path doesn't show whether the module is private.

The registries are `registry.npmjs.org`, `pypi.org`, `crates.io`, `rubygems.org`, `api.nuget.org`, `repo.packagist.org`, `hex.pm`, `pub.dev` and `crandb.r-pkg.org`. Packages from other registries stay local, unless you set one as a [mirror](#mirrors). A JavaScript plugin of your own can make any request.

An HTML export can select GitHub or GitLab from CI or Git remote metadata. The reader’s browser sends the commit and file path to that forge when opening a source file. Use `--source none` to disable those requests.

## Publishing from CI

| Output | Destination | What it contains |
| --- | --- | --- |
| HTML export | GitHub Pages or GitLab Pages | Commit titles and author names, file paths, findings and dependency data |
| Inspection store | The `repometry` branch on the forge | Full saved inspections and history |
| Review | GitHub annotations, summary and PR comment, or GitLab Code Quality, Markdown artifact and optional MR note | Findings and coverage for the change. GitLab’s history job also uploads Code Quality from the store. |

Check who can read each destination before enabling the [CI templates](ci.md). `--source none` disables source loading while leaving the exported data available to report readers.

## Mirrors

```json
{
  "plugins": [
    { "use": "@repometry/advisories", "options": { "baseUrl": "https://mirror.example/osv" } },
    { "use": "@repometry/registry", "options": { "mirrors": { "npm": "https://mirror.example/npm" } } }
  ]
}
```

The `mirrors` keys are `npm`, `pypi`, `cargo`, `rubygems`, `nuget`, `composer`, `hex`, `pub` and `cran`.

Successful registry lookups remain in the local cache, with separate directories for each mirror. For a private mirror on a shared runner, set `REPOMETRY_CACHE_DIR` to a job-owned directory and remove that directory at the end of the job.

## Proxy

```sh
export NODE_USE_ENV_PROXY=1
export HTTPS_PROXY=http://proxy.example:3128
export NODE_EXTRA_CA_CERTS=/path/to/ca.pem   # if the proxy inspects TLS
```

Git uses its own proxy settings.
