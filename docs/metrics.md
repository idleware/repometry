# Metrics

## Grades

| Grade | Maintainability: debt ratio | Security and Legal: worst issue |
| --- | --- | --- |
| A | below 5% | none |
| B | below 10% | low or unknown |
| C | below 20% | medium |
| D | below 50% | high |
| F | 50% or more | |

The debt ratio is the time to fix the maintainability issues, divided by the time to write the code. The second number is the [COCOMO](https://en.wikipedia.org/wiki/COCOMO) estimate for its lines of code.

## Maintainability

| Check | Measures | `limit` | `cost`: minutes per unit above it |
| --- | --- | --- | --- |
| `function-parameters` | Parameters of a function | 5 | 10 |
| `return-statements` | `return` statements in a function | 6 | 10 |
| `boolean-logic` | Logical operators in an expression | 4 | 10 |
| `nested-control-flow` | Nesting depth | 4 | 20 |
| `function-complexity` | Cognitive complexity of a function | 15 | 10 |
| `file-complexity` | Cognitive complexity of a file | 50 | 5 |

Complexity that a function already pays for isn't charged to its file again.

Duplicated code costs 2 minutes per line of each extra copy. A copy has at least 12 lines of code and 50 tokens, or syntax nodes in JavaScript and TypeScript.

The limits are the same for every language. To change them, set options on the `maintainability` and `duplication` plugins in [`repometry.config.json`](cli.md#configuration):

```json
{
  "plugins": [
    { "use": "maintainability", "options": { "return-statements": { "limit": 8 }, "function-complexity": { "limit": 20, "cost": 5 } } },
    { "use": "duplication", "options": { "minLines": 20, "minTokens": 80, "cost": 1 } }
  ]
}
```

Linter issues cost nothing until you price their rules. Name each rule as the report does:

```json
{
  "plugins": [{ "use": "@repometry/lint-eslint", "options": { "costs": { "eqeqeq": 5, "no-unused-vars": 1 } } }]
}
```

Saved inspections keep their limits until you analyze those commits again.

## What counts

Repometry measures the source files Git tracks, tests included. It leaves out generated and minified files, `vendor`, `third_party`, `node_modules`, `target`, `testdata` and `fixtures` folders, and the files in [`exclude`](cli.md#configuration).

A line ends at LF, CRLF or CR, and a final line break doesn't add a line. A line with any code on it counts as code, even if it also has a comment. A line with only a comment counts as a comment, and so does an empty line inside a block comment or a `#!` line at the top of a script. Other lines are blank. A docstring is a string, so its lines count as code, except empty ones. Where a parser can't read part of a file, the report says so.
