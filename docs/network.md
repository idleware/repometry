# Network access

Repometry works offline. It makes these requests only when you ask for them:

| When | Host | Sends |
| --- | --- | --- |
| You list `@repometry/advisories` | `api.osv.dev` | Package names and versions |
| You list `@repometry/registry` | The package registries below | Package names and versions |
| You pass a Git URL | That Git host | Git's own requests |

The registries are `registry.npmjs.org`, `pypi.org`, `crates.io`, `rubygems.org`, `api.nuget.org`, `repo.packagist.org`, `hex.pm`, `pub.dev` and `crandb.r-pkg.org`. Packages from other registries stay local, unless you set one as a [mirror](#mirrors). A JavaScript plugin of your own can make any request.

A published report loads source files from GitHub or GitLab in the reader's browser. `--source none` turns that off.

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

## Proxy

```sh
export NODE_USE_ENV_PROXY=1
export HTTPS_PROXY=http://proxy.example:3128
export NODE_EXTRA_CA_CERTS=/path/to/ca.pem   # if the proxy inspects TLS
```

Git uses its own proxy settings.
