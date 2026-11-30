# Docker plugins

A Docker plugin runs its code in a container. [Write a plugin](plugins.md) covers what all plugins share; this page covers what Docker adds.

| Form | Config reference | Manifest in |
| --- | --- | --- |
| Self-describing image | `docker:IMAGE` | The image's `repometry.plugin` label. Reading it needs Docker. |
| Manifest file | `./plugin.json` | The `.json` file, which names the `image`. Readable without Docker. |

## The manifest file

The [manifest fields](plugins.md#the-manifest) apply, except `create`. These fields describe the run:

| Field | Required | Meaning |
| --- | --- | --- |
| `version` | yes | The plugin's version. |
| `command` | yes | The executable and its arguments, as a list. |
| `scope` | yes | `file` runs the command per selected file; `repository` once for all. |
| `tools` | yes | At least one executable and its version, such as `{ "node": "26" }`, saved with the inspection. Pin exact versions and the image so reruns match. |
| `image` | `.json` file only | A local tag, image ID or repository digest. Not allowed in a label. |
| `fileIndependent` | no | `true` when each file's results and diagnostics do not depend on the other files. Then a local revision range can send only changed files. Default `false`. |
| `limits` | no | See [Limits and the sandbox](#limits-and-the-sandbox). |

The category is `language`, `maintainability`, `security` or `legal`. A `language` plugin has one operation, `parse`, returning code structures; the others have one, `inspect`, returning findings and measurements.

A Docker plugin always requires `docker`. Without it, a `.json` plugin is unavailable with `required executable docker is not on PATH`.

### Label

The image carries its manifest, without `image`, as one line of JSON:

```dockerfile
FROM node:26-alpine
COPY fixture.cjs /tools/fixture.cjs
LABEL repometry.plugin='{"schema":"urn:repometry:schema:plugin:1","id":"fixture","version":"1.0.0","category":"language","command":["node","/tools/fixture.cjs"],"scope":"repository","tools":{"node":"26"},"languages":[{"id":"fixture","label":"Fixture","color":"#123456","include":["**/*.fixture"],"syntax":{"lineComments":["#"],"keywords":["let","end"]}}]}'
```

```json
{ "plugins": ["docker:repometry-doc-fixture:1"] }
```

### File

A manifest file adds `image`. Use it for an image you do not control, or to keep the manifest in your repository. Its path resolves against the config file's folder.

```json
{
  "schema": "urn:repometry:schema:plugin:1",
  "id": "fixture",
  "version": "1.0.0",
  "category": "language",
  "image": "repometry-doc-fixture:1",
  "command": ["node", "/tools/fixture.cjs"],
  "scope": "repository",
  "tools": { "node": "26" },
  "languages": [
    { "id": "fixture", "label": "Fixture", "color": "#123456", "include": ["**/*.fixture"] }
  ]
}
```

```json
{ "plugins": [{ "use": "./plugins/fixture.json" }] }
```

## Tags and image IDs

Repometry never pulls an image; it runs `docker run --pull never`.

- For `docker:IMAGE`, `docker image inspect` reads the label and the image ID.
- For a `.json` manifest, `docker image inspect` resolves a tag to an image ID without running it. An image ID or repository digest, such as `name@sha256:...`, is used as it is.
- Repometry runs the image ID and records it as `image` in the plugin's applied configuration. Moving a tag changes the ID, which starts a new profile, marked in Trends.

Use an image ID or repository digest so every machine runs the same bytes. A language ID shared with another plugin, such as `go`, needs a [`parsers`](cli.md#parsers) entry.

## The request

Repometry writes one JSON object and a newline to the command's stdin. Ignore fields you do not know.

```json
{
  "schema": "urn:repometry:schema:plugin-request:1",
  "operation": "fixture/parse",
  "options": null,
  "files": [{ "path": "a.fixture", "sha256": "..." }],
  "inputs": { "files": { "contract": "repometry.source-files/v1", "files": [{ "path": "a.fixture", "sha256": "..." }] } }
}
```

| Field | Meaning |
| --- | --- |
| `schema` | `urn:repometry:schema:plugin-request:1`. |
| `operation` | `<plugin id>/parse` for a `language` plugin, else `<plugin id>/inspect`. |
| `options` | The entry's options; `null` without `optionsSchema`. |
| `files` | A reference for every file in `inputs`. |
| `inputs` | `inputs.files.files` for a repository plugin, `inputs.source.file` for a file plugin. |

A reference has the repository-relative `path` and its SHA-256. Read the file at that path from the working directory.

## The response

Write JSON Lines to stdout:

- exactly one `{ "kind": "product", "contract": …, "value": … }`;
- optional `{ "kind": "diagnostic", "message": …, "severity": … }` records. `warning` keeps the results and marks the run partial, without a path. `error` fails the operation with its message. `info`, or no `severity`, is ignored.

Blank lines are ignored.

| Plugin | `contract` | `value` |
| --- | --- | --- |
| `language`, scope `repository` | `repometry.code-structures/v1` | An array with a code structure per file. |
| `language`, scope `file` | `repometry.code-structure/v1` | One code structure. |
| `maintainability`, `security`, `legal` | `repometry.findings-and-measurements/v1` | `{ measurements, findings }`. |

[Code structure](metrics.md#code-structure) describes a structure, and [Checks](plugins.md#checks) a finding. Declare in `measures` only what the parser supplies: one that counts functions and decisions declares `["functions", "cyclomaticComplexity"]` and returns `path`, `lines`, `functions` and `cyclomaticFunctions`. Duplication needs `codeLines` and clone candidates; structural checks read `observations`.

### Syntax

A language's optional `syntax` tells the viewer how to colour its source; without it, the source is plain text. Every field is optional.

| Field | Value |
| --- | --- |
| `lineComments` | Markers that start a comment to the end of the line, such as `//` or `#`. |
| `blockComments` | Start and end marker pairs, such as `["/*", "*/"]`. May span lines. |
| `nestedBlockComments` | If true, an inner opener of the active pair nests, and the last matching closer ends the comment. |
| `strings` | Forms with an opening `quote` and optional `end` (default: `quote`). `doubleEnd` makes a doubled closer literal. Backslash escapes the next character unless `raw`. Without `multiline`, a string stops at the line end. |
| `stringPrefixes` | Letters right before a quote that belong to the string, such as `r`, `b` or `rb`; case-insensitive. |
| `keywords` | Words shown as keywords, literals such as `true` included. At most 512; case-sensitive. |
| `regexAfter` | Words after which a slash opens a regular expression. Otherwise a slash is plain. |

A marker or quote is 1 to 8 characters without whitespace. A word starts with a letter, `_` or `$`, then letters, digits, `_` or `$`. Interpolation takes the colour of its string. Nested comments and custom string ends need a Repometry version that supports them.

## Limits and the sandbox

| `limits` field | Default |
| --- | --- |
| `timeoutMs` | 30 seconds |
| `maxOutputBytes` | 8 MiB |
| `memoryBytes` | 512 MiB |
| `pidsLimit` | 128 |

Each is a positive integer. The sandbox is fixed; a manifest cannot change it:

- `docker run --rm --pull never` from a local image;
- no network, read-only root file system, no capabilities, `no-new-privileges`;
- the caller's user and group, writable `/tmp` as `HOME`, empty proxy variables;
- the files the request names, mounted read-only at `/snapshot`, the working directory, and no other files;
- the first `command` element replaces the entrypoint.

Options reach the container in the request and are saved with the inspection, so put no secret in them.

## Failures

The report records a failed run as a diagnostic, and the analysis goes on.

| Cause | Message |
| --- | --- |
| Nonzero exit code | `Process plugin exited with code <n>`, with the last three non-empty stderr lines, each cut to 240 characters. Credential-like lines become `[redacted tool output]`, and credentials in URLs and token-like strings are hidden. Stdout is not read. |
| Exit code 125, 126 or 127 | `Docker could not start the tool (exit code <n>)`, also when the plugin itself exits so. |
| `timeoutMs` passes | `Tool timed out`; the process gets `SIGKILL`. |
| stdout and stderr exceed `maxOutputBytes` | `Tool exceeded the output limit` |
| A stdout line is not a JSON object | `Invalid JSON Lines output from the process plugin` or `Invalid process plugin output record` |
| A second product, another contract or an unknown `kind` | `Expected one declared product from the process plugin` |
| No product | `Missing declared product from the process plugin` |
| The value fails the contract, as a finding with `rule` or `tool` instead of `check` does | `Invalid output for <contract>` |
| A diagnostic without `message` | `Invalid process plugin diagnostic message` |
| A diagnostic with an unknown severity | `Invalid process plugin diagnostic severity` |
| An `error` diagnostic | Its message. |
| An input that is not JSON data | `Process input must be JSON data: <plugin>/<operation>.<port>` |

Manifest errors specific to Docker ([others](plugins.md#errors)):

| Message | Cause |
| --- | --- |
| `plugins/<n>/manifest/version is required` | |
| `plugins/<n>/manifest/command/0 must name an executable` | `command` is missing or its first element empty. |
| `plugins/<n>/manifest/scope is required` | |
| `plugins/<n>/manifest/tools must identify executable versions` | `tools` is missing or empty. |
| `plugins/<n>/manifest/image is required` | A `.json` manifest without `image`. |
| `plugins/<n>/manifest/image belongs in a manifest file` | A label with `image`. |

## Example

This image parses `fixture`, a made-up language in `.fixture` files whose code is its nonblank lines. The repository-scoped `/tools/fixture.cjs`:

```js
const fs = require('node:fs');
const { inputs } = JSON.parse(fs.readFileSync(0, 'utf8'));

const value = inputs.files.files.map(({ path }) => {
  const text = fs.readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
  const lines = text ? text.replace(/\n$/, '').split('\n') : [];
  const codeLines = lines.flatMap((line, index) => line.trim() ? [index + 1] : []);
  return {
    path,
    lines: lines.length,
    functions: 0,
    classes: 0,
    commentLines: 0,
    cognitiveComplexity: 0,
    cyclomaticFunctions: [],
    cognitiveFunctions: [],
    observations: [],
    clones: { path, codeLines, candidates: [] },
  };
});

console.log(JSON.stringify({ kind: 'product', contract: 'repometry.code-structures/v1', value }));
```

Build it with the [label](#label) Dockerfile and run:

```sh
docker build -t repometry-doc-fixture:1 .
npx repometry plugins
npx repometry analyze --working-tree
npx repometry report html
```

`repometry plugins` lists it with `"use": "docker:repometry-doc-fixture:1"`, `"versionSource": "manifest"` and the language `fixture`, and the inspection records its image ID.
