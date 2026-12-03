# Write a plugin

A plugin adds files, measurements, findings or languages to an analysis. It is a manifest: an `id`, a `category` and optional metadata. A JavaScript plugin adds a `create` function that returns operations; each reads named inputs and returns one value, which Repometry saves in the report.

| Kind | Lives in | Config reference |
| --- | --- | --- |
| JavaScript | A module, local or an installed npm package, whose default export is the manifest. | `./tools/my-checks.js` or `my-package` |
| Docker | An image with the manifest in a label, or a `.json` manifest naming the image. See [Docker plugins](process-plugins.md). | `docker:IMAGE` or `./plugin.json` |

[References](cli.md#references) lists the reference forms. The library's `inspect`, `review` and `measureDiffCoverage` from `repometry` also take manifests and references in `plugins`, resolved against the repository root. `measureDiffCoverage` uses them only to pick source files and runs built-in operations only, so pass it the same language plugins as `inspect`.

Saved reports use older field names; see [Report files](store.md#report-files). This page uses the manifest names.

## The manifest

Import the types and contracts from `repometry/plugin`.

```js
import { findingResult, pluginManifestSchema, sourceFile } from 'repometry/plugin';

export default {
  schema: pluginManifestSchema,
  id: 'my-checks',
  category: 'maintainability',
  include: ['**/*.js'],
  optionsSchema: { type: 'object', additionalProperties: false, properties: { limit: { type: 'integer' } } },
  requires: { node: '>=24', tools: ['git'] },
  checks: [{ id: 'my-check', description: 'What the check reports.' }],
  create(options, context) {
    return { operations: [/* ... */], produces: [{ contract: findingResult.id, persistence: 'report' }] };
  },
};
```

| Field | Required | Meaning |
| --- | --- | --- |
| `schema` | yes | `urn:repometry:schema:plugin:1`, the value of `pluginManifestSchema`. |
| `id` | yes | A lowercase letter, then lowercase letters, digits and `-`. Unique among loaded plugins; a built-in ID is an error. |
| `category` | yes | See [Categories](#categories). |
| `version` | Docker | See [Version](#version). |
| `include`, `exclude` | no | Globs of the files the plugin works on. A config entry can replace them. |
| `languages` | `language` only | See [Languages](#languages). |
| `optionsSchema` | no | See [Options](#options). |
| `requires` | no | See [Requirements](#requirements). |
| `checks` | no | See [Checks](#checks). |
| `create(options, context)` | JavaScript | See [The create function](#the-create-function). |
| `tools` | Docker | Executables and their versions, such as `{ "git": "2.45" }`, saved with the inspection. A JavaScript plugin may also return them from `create`. |
| `image`, `command`, `scope`, `fileIndependent`, `limits` | Docker only | See [Docker plugins](process-plugins.md#the-manifest-file). An error on a JavaScript plugin. |

No other field is allowed. Repometry validates everything except `create` against the [manifest schema](../packages/core/src/main/resources/plugin-v1.schema.json), published as `@repometry/core/plugin-v1.schema.json` with `$id` `urn:repometry:schema:plugin:1`.

### Categories

| Category | Role | Returns |
| --- | --- | --- |
| `language` | Parses the files of its languages. | A code structure per file. |
| `maintainability` | Quality findings and measurements. | Findings and measurements. |
| `security` | Security findings. Counts as a security scanner; the report marks its metrics private. | Findings and measurements. |
| `legal` | License policy findings and the checked dependency scope. | Findings and measurements. |
| `coverage` | Coverage. | Measurements. A finding is an error: `Plugins in coverage do not produce findings`. |
| `source` | Locates source files for a report. | Built-in only; see [Source](cli.md#source). |

[Ignore rules](cli.md#ignore-rules) select findings by their plugin's category.

### Options

`optionsSchema` is a JSON Schema (draft 2020-12) or a boolean that the entry's `options` must match. Repometry validates options before `create`.

- Without `optionsSchema`, or with `false`, an entry with `options` is an error. `true` accepts any JSON value.
- With a schema and no `options`, the plugin gets `{}`. Repometry applies no defaults.
- Options must be JSON data. `create` receives a copy.

An invalid option names itself, such as `plugins/0/options/maxLength must be >= 20`. Options are saved with the inspection, so pass secrets through an environment variable or a file whose path is an option.

### Requirements

| `requires` key | Value | Met when |
| --- | --- | --- |
| `node` | Semver range, such as `>=24` | The running Node.js matches. |
| `repometry` | Semver range, such as `>=0.13` | The running Repometry matches. |
| `tools` | Executable names, such as `["eslint"]` | Each is an executable on `PATH`. Names have no path separator. |
| `localRepository` | `true` | The repository is a local folder, not one Repometry cloned from a URL. Declare it when the plugin runs code from the repository, such as its ESLint configuration. |

A Docker plugin also requires `docker`. A plugin whose requirements are not met is unavailable:

- `create` is not called and none of its operations run; the rest of the inspection goes on;
- `repometry plugins` prints `"available": false` and a `reason`, such as `required executable eslint is not on PATH` or `runs code from the repository, so it requires a local repository, not a clone of a URL`, and the report's applied configuration records it;
- for a language, [parsers](cli.md#parsers) can fall back to the next plugin.

### Version

The version is saved in the report, and a change starts a new profile.

| Plugin | Version from |
| --- | --- |
| Installed npm package | `package.json`; the manifest `version` is ignored. |
| Local JavaScript file | The manifest `version`, else `0.0.0`. |
| Docker image or `.json` manifest | The manifest `version`, required. |
| Built-in | Repometry. |

## The create function

`create(options, context)` returns `{ operations, produces }`, or a promise of it, once per run that uses the plugin: in `analyze`, `review` and the library requests, not in `plugins`, `report` or `view`. It may add `tools`, the executables it found and their versions, such as `{ "oxlint": "1.94.0" }`; they join the manifest's `tools`, and a change starts a new profile.

- `options` is the validated options, or `undefined` without `optionsSchema`.
- `context.root` is the absolute path of the repository root, or of the working-tree folder.
- `context.matchesPath(path)` tests a repository-relative path against the plugin's effective globs, for repository operations that read path rows.
- A thrown error stops the run, and the message names the config file.
- Any other return shape, or an operation without `execute`, gives `plugins/<n>/manifest/create must return executable operations and declared products`.

### Operations

| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `id` | string | yes | Not empty, no `/`, unique in the plugin. Its key is `<plugin>/<operation>`. |
| `role` | `'provider'` or `'inspection'` | yes | An inspection returns results for the report; a provider returns data for other operations, as a language parser does. |
| `scope` | `'file'` or `'repository'` | no | `file` (default) runs once per file; `repository` once for all the plugin's files. |
| `fileIndependent` | boolean | no | A repository provider whose result for a file does not depend on the other files. |
| `inputs` | object | yes | Port name to contract. Port names are yours; matching is by contract ID. |
| `output` | contract | yes | What `execute` returns; must be in `produces`. |
| `implementation` | string | no | A fingerprint for details the version and inputs do not carry. |
| `execute(inputs)` | function | yes | Returns the value or a promise of it. |

A contract is `{ id, accepts }`, where `accepts` is a type guard applied to every input and output.

- `inputs.read(port, contract)` returns the input on a declared port, or throws `Undeclared input contract`.
- `inputs.emitDiagnostic?.(message, path?)` records a warning: results stay valid and the inspection becomes partial. `path` defaults to the operation's file; a repository operation has none. Call it with `?.`, as the type marks it optional.

A thrown error or rejected promise fails the operation: the report records a diagnostic, the analysis goes on, and operations reading its output are blocked. A language parser throws a `SyntaxError` for a file it cannot parse: in a range, that failure, like a result, holds for the same file content in later commits, which do not parse it again. Any other error runs again in the next commit.

### Products

`produces` declares every contract an operation outputs.

| Field | Meaning |
| --- | --- |
| `contract` | The contract ID. |
| `persistence` | `report` saves the value; `transient` passes it to other operations only; `cache` keeps it out of the report (the CLI has no operation cache). |
| `valueSchema` | JSON Schema or boolean the value must match. A `report` product needs one unless it is `measurements` or `findingResult` or declares `metrics`; its value must be JSON data. |
| `metrics` | The metrics the product's rows use. A measurement row must use one of them. |

| Metric field | Meaning |
| --- | --- |
| `id`, `label` | Required. The ID is unique across plugins. |
| `unit` | Required. `count`, `ratio` or `minutes`. |
| `scope` | Required. `repository`, `file` or `function`. |
| `aggregate` | Required. `sum`, `max` or `none`. |
| `better` | Required. `lower`, `higher` or `none`. |
| `ratio` | `{ of, over }`, numerator and denominator IDs, for `unit: 'ratio'`. |
| `short`, `description`, `group`, `bands` | Optional. `bands` is four increasing numbers. |

## Checks

Declare each finding type in `checks`, so `repometry plugins` lists it without running the plugin.

| Field | Meaning |
| --- | --- |
| `id` | Required. Unique in the plugin. |
| `description` | Optional text. |
| `defaults` | Optional `{ limit, cost }`, numbers ≥ 0. A `cost` charges effort. |
| `measure` | Optional. A metric ID the plugin declares. |
| `per` | Optional. The unit, singular and plural. |

A finding in `findingResult`:

| Field | Meaning |
| --- | --- |
| `check` | Required. The check ID. |
| `plugin` | Optional; only the plugin's own ID. Repometry fills it in. |
| `level` | Required. `low`, `medium`, `high` or `unknown`. |
| `message` | Required. |
| `path`, `line`, `endLine` | Optional. `line` needs `path`, and `endLine` needs `line`. |
| `effortMinutes` | Optional minutes to fix. |
| `value`, `limit` | Optional. The judged value and the allowed one. |
| `anchor` | Optional. What the issue is about across commits, such as a function name. |
| `related` | Optional. Other locations with `path`, `line` and `endLine`. |

Security and Legal findings take their plugin's category. A maintainability finding with `effortMinutes` is a structure finding, and without it a lint finding; see [Technical debt](metrics.md#technical-debt).

## Languages

A `language` plugin lists `languages` and has exactly one provider operation: `sourceFile` to `codeStructure`, or with `scope: 'repository'`, `sourceFiles` to `codeStructures`. [Code structure](metrics.md#code-structure) describes the output.

| Field | Meaning |
| --- | --- |
| `id` | Required. Lowercase letters, digits and `-`, starting with a letter. Unique in the plugin; other plugins may provide the same language. |
| `label` | Required display name. |
| `include` | Required globs of the language's files. |
| `color` | Optional `#` and six hex digits. |
| `measures` | Optional subset of `functions`, `cyclomaticComplexity`, `cognitiveComplexity`, `classes`, `commentLines`, `codeLines`, `duplication`, `checks`. `duplication` needs `codeLines`. Other optional fields are removed from this language's structures before any operation reads them. |
| `syntax` | Optional viewer colouring; see [Syntax](process-plugins.md#syntax). |

One provider handles each file; two chosen providers claiming one file for different languages is an error. When several plugins provide a language, the user's [`parsers`](cli.md#parsers) chooses. The report stores the language catalog once, the provider of each path, and each distinct operation binding under `operations` in the applied configuration: key, input bindings, `implementation` and, for repository operations, `scope`.

## Host contracts

| Contract | ID | Exported | Supplied |
| --- | --- | --- | --- |
| `sourceFile` | `repometry.source-file/v1` | yes | Per selected file: `path` and `bytes`. A working-tree run includes untracked files Git does not ignore. |
| `codeStructure` | `repometry.code-structure/v1` | yes | Per file a language provider parsed, with `sourceFile`. |
| `sourceFiles` | `repometry.source-files/v1` | yes | Once, to repository operations: the same files. |
| `cloneSources` | `repometry.clone-sources/v1` | no | Once, after the files. |
| `lcovInput` | `repometry.lcov-input/v1` | no | Once, after the files, when coverage is imported. |
| `changesInput` | `repometry.git-line-changes/v1` | no | Diff coverage runs only, to built-in operations. |

`repometry/plugin` also exports `measurements`, `findingResult`, `codeStructures` and the types. A plugin cannot read a contract that is not exported.

A plugin sees the files left after the top-level `exclude`, narrowed by its `include` and `exclude`; see [Scope](cli.md#scope).

## How Repometry decides what runs

An analysis has three steps: per file, per repository, and after the files. Each supplies the host contracts that fit it.

1. An input is satisfied in a step by a host contract of that step or by another operation's output in the same step. Products reach only their own step.
2. An operation runs in the first step that satisfies all its inputs, if its scope fits: file operations in the file step, repository operations in the repository step. An operation that reads only after-files contracts runs once, whatever its scope.
3. An operation is skipped silently only when this run lacks a host input it reads, which means coverage was not imported; so are operations reading its output.
4. Any other unsatisfied operation is an error: an input nobody outputs, inputs no single step offers together, a cycle. Two candidates for one input are an error too.

- A reader of `codeStructure`, direct or through other products, runs only on files with a language provider that its plugin selects; a plugin without `include` takes all parsed files. Selecting no file is not an error. Where the provider fails, the reader is blocked with `Unavailable inputs`.
- Only a language provider may output `codeStructure` or `codeStructures`. Declare your own contract for your own facts.
- A reader of another plugin's product runs on a file only when both plugins select it. If only the reader selects it, the analysis stops with `Missing input <key>.<port> (<contract>)`.
- An operation that does not read the code structure runs only on text files up to 1 MiB; larger files get `Plugin inspection skipped a file larger than 1 MiB`.

## Trust

The repository config chooses the plugins. On an untrusted checkout, run `repometry analyze --no-config` to use only the built-in inspections.

- A JavaScript plugin runs in Repometry's process with your rights: it can read files, use the network and start programs. Reference only code you trust.
- `repometry plugins`, `analyze` and `review` import the module, so its top-level code runs even when the plugin is unavailable.
- An npm package resolves from Repometry's installation, which Repometry never changes; whoever installs the package decides what runs.
- A Docker plugin runs in a [sandbox](process-plugins.md#limits-and-the-sandbox) without network, on a read-only snapshot.
- [Network access](network.md) lists every host Repometry and its reports contact.
- Options are saved with every inspection and readable by anyone with the store. Put no secret in `options`.

## Example

This file plugin reports lines over a limit, with one option, `maxLength`, and one check, `long-line`. Save it as `tools/long-lines.js` and install `repometry` in the project so the import resolves.

```js
import { findingResult, pluginManifestSchema, sourceFile } from 'repometry/plugin';

/** @type {import('repometry/plugin').PluginManifest<{ maxLength?: number }>} */
export default {
  schema: pluginManifestSchema,
  id: 'long-lines',
  category: 'maintainability',
  version: '1.0.0',
  include: ['**/*.md', '**/*.js'],
  optionsSchema: {
    type: 'object',
    properties: { maxLength: { type: 'integer', minimum: 20 } },
    additionalProperties: false,
  },
  checks: [{ id: 'long-line', description: 'A line is longer than the limit.' }],
  create(options) {
    const limit = options?.maxLength ?? 80;
    return {
      operations: [{
        id: 'scan',
        role: 'inspection',
        inputs: { source: sourceFile },
        output: findingResult,
        execute(inputs) {
          const { path, bytes } = inputs.read('source', sourceFile);
          const findings = new TextDecoder().decode(bytes).split('\n').flatMap((text, index) =>
            text.length > limit ? [{
              check: 'long-line',
              level: /** @type {const} */ ('low'),
              message: `The line has ${text.length} characters. The limit is ${limit}.`,
              path,
              line: index + 1,
              value: text.length,
              limit,
            }] : []);
          return { measurements: [], findings };
        },
      }],
      produces: [{ contract: findingResult.id, persistence: 'report' }],
    };
  },
};
```

```json
{
  "plugins": [
    { "use": "./tools/long-lines.js", "options": { "maxLength": 60 }, "exclude": ["tools/**"] }
  ]
}
```

Type-check it, then analyse the working tree; `analyze` prints the inspection digest as `subject.id`:

```sh
npx tsc --noEmit --allowJs --checkJs --strict --module nodenext --target es2023 tools/long-lines.js
npx repometry plugins
npx repometry analyze --working-tree
npx repometry show DIGEST
```

Each long line becomes a `lint` finding, since it has no `effortMinutes`, saved with `tool: "long-lines"` and `rule: "long-line"`. `"maxLength": 5` stops the run before any file is read with `plugins/0/options/maxLength must be >= 20`.

## Errors

Repometry rejects an invalid plugin before the analysis. `<key>` is `<plugin>/<operation>`, and `<n>` the zero-based entry index in `plugins`. Messages from the config file start with `repometry: <file>: `, omitted below. [Configuration errors](cli.md#configuration-errors) lists reference and option errors.

### Manifest

| Message | Cause and fix |
| --- | --- |
| `plugins/<n>/manifest/<field> is retired. Write <new field>.` | An old field: `api` → `schema`, `kinds` → `category`, `claims` → `include`, `settings` → `options`, `rules` → `checks`, `config` → `optionsSchema`, `providesLanguages` → `languages`. |
| `plugins/<n>/manifest/schema must be urn:repometry:schema:plugin:1` | |
| `plugins/<n>/manifest/category must be one of language, source, maintainability, coverage, security, legal` | |
| `plugins/<n>/manifest/<field> is required` | Such as `languages` on a `language` plugin, or a language's `include`. |
| `plugins/<n>/manifest/<field> is not allowed` | A field the schema does not know. |
| `plugins/<n>/manifest/languages boolean schema is false` | `languages` on a plugin that is not `language`. |
| `plugins/<n>/manifest/languages/<m>/measures/<k> must be one of "functions", ..., "checks"` | |
| `plugins/<n>/manifest/<field> must match pattern "<pattern>"` | Such as an `id` with capitals or a blank `version`. |
| `plugins/<n>/manifest/<languages or checks>/<m>/id duplicates <id>` | |
| `plugins/<n>/manifest/create must create the plugin operations` | The default export has no `create`. |
| `plugins/<n>/manifest/create must return executable operations and declared products` | `create` returned something other than `{ operations, produces }`, with optional `tools`. |
| `plugins/<n>/manifest/create must return tools as executable names and versions` | A `tools` value from `create` is not a non-empty string. |
| `plugins/<n>/manifest/<field> belongs in a Docker manifest` | `image`, `command`, `scope`, `fileIndependent` or `limits` on a JavaScript plugin. |
| `plugins/<n>/manifest/requires/<key> must be a semver range` | |
| `plugins/<n>/manifest/requires/tools must be a list of unique executable names` | A repeated name, or one with a path separator. |
| `plugins/<n>/manifest/requires/localRepository must be equal to constant` | `localRepository` takes only `true`. |
| `plugins/<n> declares an invalid options schema: <reason>` | |
| `plugins/<n>/manifest/include/<m> must be a repository-relative path or glob. Received "<glob>".` | See the [glob rules](cli.md#scope). |

### Registration

| Message | Cause and fix |
| --- | --- |
| `Invalid or duplicate operation: <key>` | An operation `id` is empty, has `/`, or repeats. |
| `Invalid operation scope: <key>` | Not `file` or `repository`. |
| `Undeclared output for <key>: <contract>` | Add the contract to `produces`. |
| `Invalid or duplicate product for plugin <id>` | |
| `Missing or invalid product schema for <contract> in plugin <id>` | Add a `valueSchema`, or use a rows contract. |
| `Invalid metric descriptors for <contract> in plugin <id>` | A metric field is missing or out of range. |
| `Duplicate metric <metric> in plugins <a> and <b>` | Use a distinct ID. `in plugin <id>` means one plugin declares it twice. |
| `Check <check> in plugin <id> references undeclared metric <metric>` | A check's `measure` names no declared metric. |
| `Ratio <metric> in plugin <id> references invalid component <component>` | `ratio` names the metric itself or an unknown one. |
| `<key> outputs <contract>, which only a language provider supplies` | `codeStructure` or `codeStructures` from a non-provider. |
| `<key> outputs <contract>, which only the host supplies` | Declare your own contract. |
| `<key> reads <contracts>, which no plugin outputs` | Add the producer, or use a host contract. |
| `<key> reads <contracts>, which no phase of its runs offers together` | Read fewer inputs, or split the work. |
| `<key> reads <contracts>, which only operations that never run output` | The producers cannot run, as in a cycle. |
| `Language plugin <id> must declare languages with include patterns and provide exactly one code structure operation` | |
| `Language plugin <id> declares multiple languages for <path>` | One plugin's language globs overlap on a file. |
| `Parsers <a> and <b> both include <path>` | Narrow the `include` globs. |
| `parsers/<language> is required to choose among <a>, <b>` | See [Parsers](cli.md#parsers). |

### During the analysis

These stop the analysis:

| Message | Cause and fix |
| --- | --- |
| `Missing input <key>.<port> (<contract>)` | Nothing that runs for the file outputs the contract; often the producer's plugin does not select it. |
| `Ambiguous input <key>.<port> (<contract>)` | Two operations output the contract in one step. |
| `Conflicting product schemas: <contract>` | Two plugins declare a `report` product for one contract with different schemas. |
| `Invalid product schema for <key>` | The product's `valueSchema` is not valid JSON Schema; found when first planned for a file. |

These are recorded as diagnostics, and the analysis goes on:

| Message | Cause |
| --- | --- |
| `Undeclared input contract: <port> (<contract>)` | `read` used an undeclared port or contract. |
| `Invalid input: <port> (<contract>)` | The input failed `accepts`. |
| `Invalid output for <contract>` | The value failed `accepts`, as a finding without `check` does. |
| `Output violates the schema for <contract>` | The value does not match `valueSchema`. |
| `Undeclared metric from <key>: <metric>` | A row uses an undeclared metric. |
| `A finding may only name its reporting plugin <id>` | A finding's `plugin` is another plugin. |
| `Plugins in <category> do not produce findings` | A `coverage` plugin returned a finding. |
| `Unavailable inputs: <ports>` | An input operation failed or has no value. |

Docker plugins add their own [failures](process-plugins.md#failures).
