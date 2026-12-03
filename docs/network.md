# Network access

Repometry works offline unless you turn on a plugin that needs the network. This page lists every host Repometry and its reports contact, what each request carries, and how to route it through a proxy.

## Offline by default

These parts make no network request:

- parsing: every language is parsed inside Node.js, with no compiler, interpreter or download;
- the built-in inspections, license checks and linters;
- the store, `report`, and `view` of a local repository;
- [Docker plugins](process-plugins.md#limits-and-the-sandbox), which run without network.

A JavaScript plugin from your configuration runs with your rights and may use the network. See [Trust](plugins.md#trust).

## Requests from Repometry

| When | Host | What leaves the machine |
| --- | --- | --- |
| [`@repometry/advisories`](cli.md#dependency-advisories) is listed in `plugins` | `api.osv.dev` or the configured OSV mirror | Versioned Package URLs: type, name and version |
| [`@repometry/registry`](cli.md#registry-metadata) is listed in `plugins` | The public endpoint below or its configured mirror | Package name and version |
| `--repo` or `view TARGET` names a Git URL | That Git remote | Git's own requests, with your Git credentials |

Registry hosts:

| Ecosystem | Host |
| --- | --- |
| npm | `registry.npmjs.org` |
| PyPI | `pypi.org` |
| Cargo | `crates.io` |
| RubyGems | `rubygems.org` |
| NuGet | `api.nuget.org` |
| Composer | `repo.packagist.org` |
| Hex | `hex.pm` |
| Pub | `pub.dev` |
| CRAN | `crandb.r-pkg.org` |

The advisory and registry plugins send `User-Agent: repometry/<version>`. Requests carry no credentials. Registry redirects stay on the same origin. OSV requests reject redirects. An unavailable endpoint leaves its dependencies unchecked and makes the inspection partial. `analyze` exits with 2 for a partial inspection.

## Mirrors

Set mirror URLs in plugin options. The OSV `baseUrl` receives the OSV v1 paths. Each entry under `mirrors` receives the corresponding public metadata API paths below its base prefix.

```json
{
  "plugins": [
    { "use": "@repometry/advisories", "options": { "baseUrl": "https://mirror.example/osv" } },
    { "use": "@repometry/registry", "options": { "mirrors": { "npm": "https://mirror.example/api/npm" } } }
  ]
}
```

The registry keys are `npm`, `pypi`, `cargo`, `rubygems`, `nuget`, `composer`, `hex`, `pub` and `cran`. A configured endpoint handles eligible public packages of that ecosystem and packages whose committed registry origin matches the configured endpoint. Requests for those packages use the configured origin. Advisory lookups keep their existing public-origin eligibility. A failing mirror stays in effect for the request. The registry cache separates configured mirrors by base URL.

Use HTTPS base URLs, or HTTP on loopback for local testing. Plugin settings are saved with each inspection, so the URLs reject credentials, queries and fragments. Route authentication through your own proxy. Supply mirror settings through an explicitly chosen `--config` when analysing a Git URL.

## Registry origin evidence

- NuGet uses a repository `NuGet.Config` that clears inherited sources and selects a single public or configured NuGet endpoint. Multiple applicable configuration files, competing sources, package source mappings or disabled sources leave packages unchecked. [NuGet configuration reference](https://learn.microsoft.com/en-us/nuget/reference/nuget-config-file)
- Go's `go.sum` records integrity and the effective module proxy comes from the environment, so Repometry keeps Go registry lookups off. [Go modules reference](https://go.dev/ref/mod)
- Gradle lockfiles record versions and configurations. Gradle keeps repository identity separately in its local metadata cache, so Repometry keeps Maven metadata lookups for Gradle dependencies off. [Gradle dependency locking](https://docs.gradle.org/current/userguide/dependency_locking.html), [Gradle dependency caching](https://docs.gradle.org/current/userguide/dependency_caching.html)
- A Carton snapshot can be installed from a local bundle or a CPAN mirror. Its author and archive pathname establish the release coordinate, while Carton selects the source separately. Repometry keeps MetaCPAN lookups off. [Carton install documentation](https://metacpan.org/pod/Carton%3A%3ADoc%3A%3AInstall)

## Requests from a report

An exported report is static files. The browser of whoever opens it makes these requests:

| When | Host |
| --- | --- |
| [`source`](cli.md#source) is `github` on GitHub.com | `raw.githubusercontent.com` |
| `source` is `github` on GitHub Enterprise Server | That server, `/<owner>/<repo>/raw/…` |
| `source` is `gitlab` | The GitLab server's API, `/api/v4/projects/…/repository/files/…/raw` |
| `source` is `local` or `none` | None. `local` reads source files exported next to the report. |

A source file that can't be fetched shows no code; the rest of the report works.

The Markdown that `review` writes shows its status flag as an image from `raw.githubusercontent.com/idleware/repometry`. The forge or the reader's browser loads it.

## Installing

`npx repometry` and `npm install` download packages from the npm registry your npm configuration names. Repometry itself downloads nothing at run time.

## Allow list

To allow every Repometry feature, allow HTTPS to:

- the OSV endpoint you use, for advisories;
- the registry endpoints your lockfiles and mirror settings use, for registry metadata;
- your forge, for source files in reports and for Git URLs;
- your npm registry, for installing.

Without any of them, Repometry still analyses and reports; only the features above go without data.

## Proxy and certificates

Repometry uses Node.js's built-in `fetch`, so Node.js settings apply:

```sh
export NODE_USE_ENV_PROXY=1
export HTTPS_PROXY=http://proxy.example:3128
export NO_PROXY=localhost,127.0.0.1
```

- `NODE_USE_ENV_PROXY=1` makes Node.js read `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY`. Without it, Node.js ignores them. See [Node.js proxy support](https://nodejs.org/api/http.html#built-in-proxy-support) for the versions that support it.
- For a proxy that inspects TLS, add its certificate with `NODE_EXTRA_CA_CERTS=/path/to/ca.pem`, or trust the system store with `NODE_OPTIONS=--use-system-ca`.
- Git uses its own proxy and certificate settings, such as `http.proxy` and `http.sslCAInfo`.
