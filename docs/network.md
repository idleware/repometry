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
| [`@repometry/advisories`](cli.md#dependency-advisories) is listed in `plugins` | `api.osv.dev` | Versioned Package URLs: type, name and version |
| [`@repometry/registry`](cli.md#registry-metadata) is listed in `plugins` | The registry of each ecosystem in the lockfile, below | Package name and version |
| `--repo` or `view TARGET` names a Git URL | That Git remote | Git's own requests, with your Git credentials |

Registry hosts:

| Ecosystem | Host |
| --- | --- |
| npm | `registry.npmjs.org` |
| PyPI | `pypi.org` |
| Cargo | `crates.io` |
| RubyGems | `rubygems.org` |
| Composer | `repo.packagist.org` |
| Hex | `hex.pm` |
| Pub | `pub.dev` |
| CRAN | `crandb.r-pkg.org` |

Go, Gradle, NuGet and Carton lockfiles don't record where a package came from, so Repometry asks `proxy.golang.org`, `repo1.maven.org`, `api.nuget.org` and `fastapi.metacpan.org` nothing today. Allow them too if you want to be ready for a later release.

- Both plugins use HTTPS only, query only dependencies with evidence of a public registry origin, and keep private, Git, path and workspace packages local.
- Requests carry no credentials. Redirects stay on the same host.
- A request that fails or is blocked leaves those dependencies unchecked. The analysis still completes, marked partial: `analyze` exits with 2.
- These hosts are fixed. Neither plugin can be pointed at a mirror.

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

- `api.osv.dev`, for advisories;
- the registry hosts above that your lockfiles use, for registry metadata;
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
