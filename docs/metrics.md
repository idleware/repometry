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

| Issue | Limit | Minutes per unit above it |
| --- | --- | --- |
| Parameters of a function | 5 | 10 |
| `return` statements in a function | 6 | 10 |
| Logical operators in an expression | 4 | 10 |
| Nesting depth | 4 | 20 |
| Cognitive complexity of a function | 15 | 10 |
| Cognitive complexity of a file | 50 | 5 |

Complexity that a function already pays for isn't charged to its file again.

Duplicated code costs 2 minutes per line of each extra copy. A copy has at least 12 lines of code.

The limits are the same for every language and can't be changed.

## What counts

Repometry measures the source files Git tracks, tests included. It leaves out generated and minified files, `vendor`, `third_party`, `node_modules`, `target`, `testdata` and `fixtures` folders, and the files in [`exclude`](cli.md#configuration).
