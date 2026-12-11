# Write a plugin

A plugin adds issues, measurements or a language. Write it in JavaScript, or in anything that runs in Docker.

## JavaScript

This plugin reports every TODO. Save it as `tools/todos.js` and install `repometry` in the project:

```js
import { findingResult, pluginManifestSchema, sourceFile } from 'repometry/plugin';

export default {
  schema: pluginManifestSchema,
  id: 'todos',
  category: 'maintainability',
  include: ['**/*.js'],
  checks: [{ id: 'todo', description: 'A TODO is left in the code.' }],
  create: () => ({
    operations: [{
      id: 'scan',
      role: 'inspection',
      inputs: { source: sourceFile },
      output: findingResult,
      execute(inputs) {
        const { path, bytes } = inputs.read('source', sourceFile);
        const findings = new TextDecoder().decode(bytes).split('\n').flatMap((text, index) =>
          text.includes('TODO') ? [{ check: 'todo', level: 'low', message: text.trim(), path, line: index + 1 }] : []);
        return { measurements: [], findings };
      },
    }],
    produces: [{ contract: findingResult.id, persistence: 'report' }],
  }),
};
```

List it in `repometry.config.json` and run it:

```json
{ "plugins": ["./tools/todos.js"] }
```

```sh
repometry analyze
repometry view
```

To share it, publish it as an npm package and list the package name.

| Field | Meaning |
| --- | --- |
| `category` | `maintainability`, `security`, `legal`, `coverage` or `language` |
| `include`, `exclude` | The files it works on |
| `optionsSchema` | JSON Schema of its options, which `create` receives |
| `requires` | What it needs, such as `{ "tools": ["git"] }`. Without it, the plugin is skipped |

An issue's `level` is `low`, `medium`, `high`, `critical` or `unknown`. Advisories use `critical` for a CVSS score of 9 or more. One critical security issue gives Security an F; a critical legal issue counts as high. Give an issue `effortMinutes` to count toward technical debt. The types in `repometry/plugin` describe every field.

Process-backed plugins can use `@repometry/tool-process` for bounded execution, temporary source snapshots and per-rule costs.

## Languages

A language plugin returns the structure of each file. This is the smallest one:

```js
import { codeStructure, pluginManifestSchema, sourceFile } from 'repometry/plugin';

export default {
  schema: pluginManifestSchema,
  id: 'ini',
  category: 'language',
  languages: [{ id: 'ini', label: 'INI', include: ['**/*.ini'], measures: ['codeLines'] }],
  create: () => ({
    operations: [{
      id: 'parse',
      role: 'provider',
      inputs: { source: sourceFile },
      output: codeStructure,
      execute(inputs) {
        const { path, bytes } = inputs.read('source', sourceFile);
        const lines = new TextDecoder().decode(bytes).trimEnd().split('\n');
        return { path, lines: lines.length, codeLines: lines.flatMap((line, index) => line.trim() ? [index + 1] : []) };
      },
    }],
    produces: [{ contract: codeStructure.id, persistence: 'transient' }],
  }),
};
```

`measures` lists what the parser supplies. Add functions, complexity and duplication as you need them. The `CodeStructure` type shows their format.

### Tree-sitter

Install `@repometry/tree-sitter` and put `grammar.wasm` beside the plugin module. Build it in the [Gleam grammar repository](https://github.com/gleam-lang/tree-sitter-gleam) with [`tree-sitter build --wasm`](https://tree-sitter.github.io/tree-sitter/cli/build.html), using grammar ABI 13 through 15.

```js
import { treeSitter } from '@repometry/tree-sitter';

export default treeSitter({
  language: {
    id: 'gleam',
    label: 'Gleam',
    color: '#ffaff3',
    extensions: ['.gleam'],
    measures: ['codeLines', 'commentLines', 'functions'],
    syntax: { lineComments: ['//'] },
  },
  tool: { package: 'tree-sitter-gleam', version: '1.0.0' },
  asset: new URL('./grammar.wasm', import.meta.url),
  rules: { function: { flow: 'function', requiresBody: true } },
});
```

The keys in `rules` are grammar node types. `comments` defaults to the `comment` node type, and function names default to the grammar's `name` field. Add the npm package or module to the profile's `plugins` list.

By default the plugin parses files with its `extensions` and files that match its `globs`. `exactNames` lists file names, matched case-sensitively, that the report shows as your language without parsing them. To parse such a file, add it to the plugin's `include` in the profile.

The report saves your `syntax` once per language, so a saved report keeps its highlighting where your plugin isn't installed.

## Docker

The image carries its manifest in a label:

```dockerfile
FROM node:24
COPY todos.cjs /todos.cjs
LABEL repometry.plugin='{"schema":"urn:repometry:schema:plugin:1","id":"todos","version":"1.0.0","category":"maintainability","command":["node","/todos.cjs"],"scope":"repository","tools":{"node":"24"},"include":["**/*.js"],"checks":[{"id":"todo"}]}'
```

The command reads a JSON request from stdin, opens the files in its working directory and prints one JSON line:

```js
const fs = require('node:fs');

const { files } = JSON.parse(fs.readFileSync(0, 'utf8'));
const findings = files.flatMap(({ path }) =>
  fs.readFileSync(path, 'utf8').split('\n').flatMap((text, index) =>
    text.includes('TODO') ? [{ check: 'todo', level: 'low', message: text.trim(), path, line: index + 1 }] : []));

console.log(JSON.stringify({
  kind: 'product',
  contract: 'repometry.findings-and-measurements/v1',
  value: { measurements: [], findings },
}));
```

Build the image and list it as `docker:IMAGE`:

```sh
docker build -t todos .
```

```json
{ "plugins": ["docker:todos"] }
```

It runs without network access, with a read-only snapshot and CPU, memory and process limits. Repometry never pulls images.

## Security

A local checkout’s configuration is trusted and JavaScript plugins run with your rights. A repository opened by URL can select only installed `@repometry/*` plugins unless you supply your own `--config`. Plugin options are saved with every inspection, so keep secrets out of them.
