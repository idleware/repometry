# Metrics

## Technical debt

Technical debt is the estimated minutes to fix the code smells Repometry finds. Limits and costs are the same for every language, and no option changes them. Each language measures the inputs its own way; see [Languages](native-languages.md#measurements).

A structural check fires above its limit and costs a fixed number of minutes per unit above it. Nested functions are measured on their own and do not add to the enclosing function.

| Check | Value | Limit | Minutes per unit above |
| --- | --- | --- | --- |
| `function-parameters` | Declared parameters of a function | 5 | 10 |
| `return-statements` | `return` statements in a function | 6 | 10 |
| `boolean-logic` | Logical operators in one expression | 4 | 10 |
| `nested-control-flow` | Deepest control-flow nesting in a function, or in code outside functions | 4 | 20 |
| `function-complexity` | Cognitive complexity of a function | 15 | 10 |
| `file-complexity` | Cognitive complexity of a file | 50 | 5 |

A file's complexity includes its functions, so `file-complexity` charges only its units above 50 minus the units by which its functions exceed 15 in total, never below zero. A finding left with zero minutes stays in the report.

A `try` block and its `finally` add no nesting or complexity. A `catch` clause, or Python's `except`, is a nesting level and adds one plus its depth: a `try`/`catch` at the top of a function has depth 1 and adds 1.

The duplication checks `identical-code` and `similar-code` compare repeated syntax subtrees of at least 50 nodes and 12 code lines; tree-sitter languages compare sequences of at least 50 significant tokens and 12 code lines instead ([Duplication](native-languages.md#duplication)). Occurrences match when their similar fingerprints, which ignore names and literals, match; the finding is `identical-code` when the exact fingerprints match too. Larger subtrees match first, an occurrence overlapping one already matched is dropped, and a group needs two occurrences left. The first occurrence, by path and position, is free; each other costs 2 minutes per code line. The finding sits in the first occurrence's file with the whole cost and lists the others in `related`.

These findings have level `medium`, which does not affect cost, and record `value`, `effortMinutes` and, for structural checks, `limit`. Only `structure` and `duplication` findings add effort; a file's effort is the sum of its findings, and the repository's the sum of its files. Imported lint findings, security findings (`security`, `dependency`, `secret`, `infrastructure`) and findings an [ignore rule](cli.md#ignore-rules) matches add none.

## Debt ratio and grades

```text
debt ratio       = effort minutes / development cost
development cost = 2.4 × (code lines / 1000) ^ 1.05 × 9600 minutes
```

The development cost is the basic COCOMO organic estimate at 9,600 minutes (160 hours) per person-month; the report names it `basic-cocomo-organic`. Code lines are the `repometry.code-lines/v1` measurement: nonblank lines without comment-only lines and the interpreter directive. Without code lines there is no ratio.

Effort and code lines cover the same files: every source file a language selects, tests included. Repometry leaves out:

- the `.git`, `.repometry`, `node_modules` and `target` folders;
- `**/.yarn`, `**/.pnp.{js,cjs,loader.mjs}`, `**/vendor`, `**/third_party`, `**/testdata`, `**/fixtures`, `**/__fixtures__`, `**/*.min.{js,cjs,mjs}` and `**/*{.,-}bundle.{js,cjs,mjs}`;
- the paths in `exclude`;
- generated files: those ending with a source map comment, or of at least 1,024 bytes whose nonblank lines average over 300 characters.

| Grade | Maintainability: debt ratio | Security and Legal: worst finding |
| --- | --- | --- |
| A | below 5% | none |
| B | 5% to below 10% | `low` or `unknown` |
| C | 10% to below 20% | `medium` |
| D | 20% to below 50% | `high` |
| F | 50% or more | |

- Security grades the findings of `security`, `dependency`, `secret` and `infrastructure`. It exists only when a security scanner plugin ran or the config imports such findings.
- Legal grades `legal` findings and needs license evidence. Its summary, `quality.legal`, records the grade, finding counts, dependencies `checked` and dependency inputs; inputs are zero when only project licenses or vendored code were checked. With inputs, `unknownLicenses` and `deniedLicenses` split the dependency findings, and `licenseKinds` counts `osi`, `other` and `unknown`, which add up to `checked`. See [License checks](cli.md#license-checks).
- Maintainability's summary, `quality.maintainability`, records `smells`, `effortMinutes`, `debtRatio` and `grade`.

When some files lack check inputs or do not parse, maintainability grades the measured subset, effort and code lines alike, and `gradeCoverage` records the graded and total file counts; repository totals cover the parsed files. With no inputs at all, maintainability is unknown.

A report records its limits, costs and debt model under `appliedConfig.maintainability`, and each finding its `effortMinutes`. A saved report keeps the numbers of the version that made it.

### Example

A function with 7 parameters and cognitive complexity 22, in a file with complexity 60:

| Finding | Value | Limit | Units | Minutes |
| --- | --- | --- | --- | --- |
| `function-parameters` | 7 | 5 | 2 | 20 |
| `function-complexity` | 22 | 15 | 7 | 70 |
| `file-complexity` | 60 | 50 | 10 − 7 = 3 | 15 |

The file costs 105 minutes. A 20-line block repeated in three places adds 2 × 20 × 2 = 80 minutes, for 185. With 2,000 code lines, the development cost is 2.4 × 2^1.05 × 9600 ≈ 47,705 minutes, so the ratio is 0.39% and the grade A. Grade B starts at 2,386 minutes.

## Coverage counts

Each file in `repometry.lcov-lines/v1` can carry `functionCalls`, `[declarationLine, calls]` pairs ordered by line. The importer reads LCOV records, converting Go blocks and Cobertura classes and methods to them first. It pairs function declarations and calls by name and occurrence within each record and sums matching counts; several declarations can share a line, and zero is a recorded zero.

The importer keeps the lines the language provider classifies as code, or else the valid lines the records report. A source gutter shows `functionCalls` on declaration lines and raw hits inside `functionBodies`; at module level, a hit can be a module load.

## Metric catalogs

Plugins declare metrics in their [products](plugins.md#products). The Git inventory also records tracked regular files after exclusions; binary or unreadable files have an unknown line count.

Each report has its own metric catalog. The repository summary merges them into one catalog and remaps commit values; a detail file carries its own catalog, joined by metric ID.

- An omitted metric in a commit was not measured.
- An omitted file value of a measured metric is zero for a file in scope.
- `null` marks a metric whose provider facts are unavailable for that file or aggregate.
- A ratio names its numerator and denominator IDs and rolls up as a ratio of sums.

## Dependencies

The dependency inventory comes from the snapshot's lockfiles and any imported SBOM. It does not affect any grade or badge.

- Each input has an ecosystem label, such as `npm` or `Composer`, or `Unknown` without evidence, as with some SBOMs.
- Packages keep their source's native group names; `inspection.licenseInputs[].unlabelled` counts packages without one.
- Rows record the source type, lockfile range, directness, integrity metadata and, where recorded, the install-script flag and deprecation message. Unrecorded fields are omitted.
- Composer sources are `registry` (remote distribution with repository evidence), `url` (other remote distribution) or `git` (Git source without a distribution). Composer [prefers distributions](https://getcomposer.org/doc/06-config.md#preferred-install) by default.
- npm v2 and v3 lockfiles record direct dependencies and graph paths. Installed packages resolve through ancestor `node_modules` folders and workspace links. Workspace roots drive directness and are not counted. A `prod` row has no `dev`, `optional`, `peer` or `devOptional` flag. Reinspect older npm snapshots to fill these fields.

A commit summary can carry `dependencies`:

| Field | Value |
| --- | --- |
| `total`, `inputs` | Packages and inputs; zero when no lockfile was found. |
| `direct` | Packages recorded as direct; absent when no input records directness. |
| `withFindings` | Package rows matched to a Legal finding by input path and name, or to an advisory; each row counts once. File-level findings do not count. |
| `advisoryStatus` | Whether the advisories check completed. |
| `vulnerable`, `advisoryCheckedAt` | Affected package rows and the check date, after a completed check. |
| `advisoryReason` | Why the check could not run. |
| `advisoryUnchecked` | Package rows the check skipped. |

The inspection details name the inventory as `dependencyAsset`, `dependencies/<digest>.tsv`: an index that lists the inventory's parts, each `dependencies/<digest>.tsv` beside it. The SHA-256 digest in a name covers the file's exact bytes, so identical inventories share one index and inventories of nearby commits share most parts. Export and `view` serve the same text. The files hold no raw integrity values, resolution URLs or registry URLs. Older reports may lack dependency counts.

### Dependency table format

Both kinds of file are UTF-8 text. Each section starts with its name, a tab and a decimal row count. Rows end with LF; fields are tab-separated, with `\\`, `\t`, `\n` and `\r` escaping backslash, tab, LF and CR. Indexes are zero-based.

A part is a run of one lockfile's packages in line order. A run ends after a package whose name hashes to zero modulo 64 (FNV-1a over UTF-16 code units), or with the lockfile, so a change to a few packages rewrites only the runs that hold them. A part names no lockfile and no absolute line, so the same run in another commit or lockfile is the same file.

The index starts with `urn:repometry:schema:viewer-dependency-index:1`, then `urn:repometry:schema:viewer-dependencies:2`, or `:3` when a package records a local declaration, license file or registry license.

| Index section | Rows |
| --- | --- |
| `advisories` | Optional, before `inputs`: OSV ID, optional CVE alias, level, CVSS score, summary, reference URL, fixed versions. |
| `inputs` | The number of inputs, each followed by its own sections below. |
| `input` | Path, ecosystem label, optional SBOM format, optional unverified flag, and the `osi`, `other` and `unknown` license counts. |
| `facts` | What the reader records: `direct`, `integrity`, `installScripts`, `deprecated`, `edges`, `license`. A listed fact makes an absent package flag mean no; otherwise absent means unrecorded. A fact the graph reports as lost is omitted. npm always lists `installScripts` and `deprecated`; Composer lists `integrity` when a package has a valid checksum. |
| `losses` | Value-sorted graph losses. |
| `group-counts` | Each native label and its count. |
| `graph` | One format and ecosystem row when recorded, else zero; then `roots`, and `root-edges`: a root's index and its edge targets. |
| `parts` | The input's parts in line order: digest and the first package's lockfile line. |
| `advisory-links` | A package position, counted across the input's parts in order, and its advisory indexes. |

A part starts with `urn:repometry:schema:viewer-dependency-part:1`.

| Part section | Rows |
| --- | --- |
| `sources`, `groups`, `licenses` | Value-sorted tables. A `groups` row is one set of native labels; a `licenses` row is an expression and its kind. |
| `packages` | In line order: name, version, source, group-set and license indexes, flags, the lines between it and the previous package where that count differs from the previous package's (none for the first), line count. Any other empty field is unrecorded or an empty group set. |
| `extras` | Sparse: package index, the length of the prefix its ID shares with the part's previous ID, the rest of the ID, deprecation message. |
| `edges` | A package index and its edge targets, in recorded order. A target is `=` and a package name where one package with an ID in the lockfile has that name, else `#` and an ID. |

| Flag bit | Meaning |
| --- | --- |
| 1, 2 | Directness recorded; direct dependency. |
| 4, 8 | Integrity present; install script. |
| 32, 64 | Explicit false for integrity; for install script. |
| 16 | Deprecation message. |
| 128 | Overlong license. |
| 256 | Explicitly empty version. |
| 512 | License from the Go module cache. |
| 1024, 2048, 4096 | Version 3: local package declaration; identified license file; public registry. |

A package has at most one provenance flag. Check dates live in the commit summary, so identical inventories share the files. `dependencyParts` and `decodeDependencyAsset` in the report's `dependency-table.js` read them.


## Code structure

This is the contract of a language provider; see [Languages](plugins.md#languages). A file provider reads `sourceFile` and emits `codeStructure`. A repository provider reads `sourceFiles` and emits `codeStructures`, at most one per input path; a missing one marks that file's analysis incomplete. `repometry/plugin` exports the contracts, and ports match by contract ID. Paths are relative to the repository root, with `/`.

| Field | Meaning |
| --- | --- |
| `path`, `lines` | Always present. `lines` counts physical lines, blank and comment lines included; a final line terminator adds none. JavaScript and TypeScript use Git’s LF line numbering, with CRLF counted once and Unicode separators kept within their line. |
| `commentLines` | Lines with only a comment or interpreter directive. |
| `codeLines`, `clones.codeLines` | Distinct code lines, ascending. A line with code and a comment is code. |
| `functions`, `classes` | Declarations and expressions the language recognizes. |
| `cyclomaticFunctions`, `cognitiveFunctions` | Each measured function's score. Omit `name` for anonymous functions. Coordinates are 1-based; JS and TS columns count UTF-16 code units. |
| `functionBodies` | Optional sorted, merged, 1-based inclusive line ranges of function bodies. Empty means none found; omit it when the provider cannot tell. |
| `observations` | Raw counts and locations for the maintainability checks, which apply the limits and costs. Each names its check in `check`. |
| `clones` | Candidate fingerprints, line ranges and half-open source offsets. Compare fingerprints only within one scheme. For JS and TS, candidates are Babel subtrees; exact fingerprints keep identifiers and literals, similar ones normalize them. |

Go methods use receiver-qualified names, such as `UUID.String` or `(*UUID).String`. Python uses dotted names, such as `Serializer.loads` or `Report.render.line`.

A language's `measures` selects the optional facts it supplies; the rest stay unknown. Zeros and empty arrays are completed measurements. A file without observations or clone data records which check groups were skipped, and repository totals need every selected file measured.

Built-in metric IDs describe the measurement, not the parser. In v2 reports and summaries, the six earlier `-babel` IDs read as the same metrics. A provider that measures differently needs its own metric definition to compare with this history.
