# Store format

A store holds saved inspections: `.repometry/` at the repository root by default, another folder with `--store PATH`, or a storage branch with `--store git:REF`. This page is for reading the files; let Repometry write them.

## Layout

| Path | Holds |
| --- | --- |
| `commits/<sha>/report.json` | The inspection of one commit, by full commit ID. |
| `working-trees/<id>/report.json` | An `analyze --working-tree` inspection. The ID is a SHA-256 digest of the files' paths and contents. |
| `objects/<2 hex>/<content id>-<path hint>.json` | The parts that report files refer to. See [Objects](#objects). |
| `advisories/<id>.json` | A shared OSV advisory from the [advisories plugin](cli.md#dependency-advisories), updated when OSV changes it. Reports keep the package links and check state. |
| `registry/<ecosystem>/<name>/<version>.json` | A package version's license, authors, publish date and fetch time from the [registry plugin](cli.md#registry-metadata), written once. Names keep `a-z 0-9 . _ -`, write an uppercase letter as `!` and its lowercase, and percent-encode other bytes. |
| `summary.json` | A summary row for each saved commit. |
| `reviews/<number>.json` | A pull request review saved by Repometry 0.8 or earlier. The viewer still lists them; `review` now saves nothing. |
| `manifest.json` | Marks a store. Written on the first save. A store from 0.10 or earlier may lack it and stays readable, but `--store git:REF` requires it. |

Other files in `.repometry/`, such as the default `report/` output, are not part of the store. The store has no cache: `view` caches source files, and the registry plugin its answers, in a system folder that `repometry cache path` prints, `repometry cache clear` empties and `REPOMETRY_CACHE_DIR` moves.

All files are UTF-8 JSON. Repometry writes each file under a temporary name and renames it into place, objects before the report that names them, so a reader never sees a partial file.

## Report files

A commit's report file has two lines. The first opens the object with the schema and the summary row and ends with a comma; the second holds the rest.

```text
{"schema":"urn:repometry:schema:report-store:3","summary":{"sha":"…","revision":"…",…},
"profile":"…","tree":"…","report":{…}}
```

To read only the summary row, replace the first line's final comma with `}` and parse it. The row is the one `summary.json` lists, with the commit's own metric catalog. In versions 2 and 3, hash the storage schema, an LF, and the serialized body with SHA-256 to verify `revision`. The body excludes the schema and summary. Version 1 hashes the rebuilt report. A working tree's report file is one line without a summary row.

| Field | Value |
| --- | --- |
| `profile` | ID of the profile object. |
| `tree` | ID of the root directory object. |
| `products` | Optional. Maps `products/<contract>` to the object IDs of shared repository products. |
| `report` | The report, schema `urn:repometry:schema:report:2`, without the parts kept in objects. Its `appliedConfig` keeps only `churnWindow`; `definitions` and every `pluginData` entry except `products` and `inventory` are `null`. |

Saved field names predate the [config](cli.md#configuration) and [plugin](plugins.md) terms, and stay so old reports stay readable:

| Saved | Current |
| --- | --- |
| finding `tool`, `findingIgnore[].tool` | `plugin` |
| finding `rule`, `findingIgnore[].rule` | `check` |
| `ruleSkips` | skipped checks |
| plugin `api` | manifest `schema` |
| plugin `kinds` | `category` |
| plugin `claims` | `include` |
| plugin `settings` | `options` |
| plugin `providesLanguages` | `languages` |

The row lists are `measurements`, `diagnostics` (since version 3), `findings`, `ruleSkips`, `pluginData.inventory` and each list under `pluginData.products`. A row without a file stays as it is. File rows become `[first, count]` entries: `count` consecutive files from index `first` in the tree's sorted paths (UTF-16 code unit order), each contributing its next run of rows. Expanding the entries in order restores the saved order. Shared products are not split this way.

Line coverage, the `repometry.lcov-lines/v1` product, stays in the report file. The `repometry.license-dependencies/v2` product is a shared object for identical inventories, and its `report.pluginData.products` entry is then `null`. Older reports may carry it inline; saving again moves it to an object.

## Objects

An object name has two parts:

- the content ID: the first 32 hex digits of the SHA-256 of the object's bytes;
- the path hint: the first 8 hex digits of the SHA-256 of the described path: `/` for the root, `/src/` for a directory, `/src/a.js` for a file, an empty string for a profile, `products/<contract>` for a shared product.

The `objects/` subfolder is the first two digits of the path hint. Objects never change, so unchanged results are stored once, and copying objects between stores never conflicts. Reading a report checks it against its summary `revision`; `store check` also checks each object against its content ID. Nothing checks the path hint.

| Object | Content |
| --- | --- |
| Profile | `{"appliedConfig": …, "definitions": …, "catalog": …}`: the applied configuration with `churnWindow` `null`, the metric definitions, and any `pluginData` catalog entries. It lists the plugins that took part, their tools with versions, and the file selectors of the languages present; a parser counts only if it parsed a file. Any change starts a new profile, marked in Trends. See [Profile](native-languages.md#profile). |
| Directory | An array of `[name, entry]` pairs sorted by name. A subdirectory's name ends with `/`, and its entry is its object ID. A file's entry has an optional `inventory` (its inventory rows) and an optional `data` (its data object ID). |
| Data | Maps `measurements`, `diagnostics` (since version 3), `findings`, `ruleSkips` and `products/<contract>` to the file's runs of rows, in the order the report's entries use them. Each row has `"path": 0` in place of the path, keys in order. Inventory rows in directory objects use the same runs. |
| Shared product | The complete row array of one repository product. |

Readers also accept a directory split across several objects. Its parent lists the name once per block in sorted order. Each block contains a disjoint range of children.

To rebuild a report: read the profile and root directory objects, walk the directories to collect paths, inventory rows and data objects, expand each `[first, count]` entry in order, set each row's `path`, restore the profile's parts, and load each shared product named in `products`.

## Summary

`summary.json` has schema `urn:repometry:schema:repository-summary:1`. `commits` holds every saved commit's summary row, newest first. The rows' catalogs merge into one root `metrics` array, and each row's `values` are keyed by position in it.

`analyze` rewrites `summary.json` when it saves. A local store does not need it. A storage branch uses it when it lists exactly the branch's commits, and otherwise reads each report file's first line.

## Storage branch

A storage branch holds a store at its root, with this `manifest.json`:

```json
{ "schema": "urn:repometry:schema:metabranch:1" }
```

`--store git:REF` reads it straight from Git, without a checkout. `REF` is anything Git resolves to a commit or tree, such as `repometry`, `origin/repometry` or a commit ID. Repometry resolves the tree once, so a concurrent push does not mix versions. It refuses a tree without the manifest and reads only commit reports. The branch is read-only to Repometry: `analyze` and `store check` need a local store. [CI](ci.md) shows how a workflow adds to it.

```sh
git fetch origin repometry
npx repometry report html --store git:origin/repometry
```

## Reading inspections

These commands print JSON from the store that `--store` selects, a storage branch included.

| Command | Prints |
| --- | --- |
| `repometry history` | A summary of each saved inspection. |
| `repometry show REVISION` | The saved report of a commit, or of a working tree by its digest. |
| `repometry show REVISION --files` | The metrics of each file in that report. |

`show` reads saved inspections only; run `analyze` first.

## Reports saved before 0.8.0

Before 0.8.0, a report file held the whole report without objects. Its first line has the same summary row under schema `urn:repometry:schema:compact-json:1`, and the rest is compact JSON:

- `strings` lists the strings, and `shapes` the key lists of objects.
- In `data`, `null`, booleans and numbers stand for themselves; `[0, i]` is string `i`, `[1, …]` an array, and `[k, …]` with `k` ≥ 2 an object with the keys of shape `k − 2`.

Repometry reads these files, and a plain report with schema `urn:repometry:schema:report:2`, as they are; a store can mix all types. Analysing such a commit again without `--skip-saved` saves it in the current layout.

## Checking a store

```sh
npx repometry store check
```

`store check` verifies that each saved report's objects exist and match their content IDs, that the report rebuilds, is valid, belongs to the commit or working tree its folder names, and matches its summary `revision`. Reports from before 0.8.0 get the same checks without objects. It also compares `summary.json` with the saved commits.

The result has schema `urn:repometry:schema:store-check:1`:

| Key | Value |
| --- | --- |
| `reports`, `objects`, `unreferenced` | Counts of reports, objects they reach, and objects no report reaches. |
| `summary` | `current` or `stale`. |
| `problems` | Each broken report, as `missing-objects` or `corrupt-objects` with the object IDs, or `unreadable` with the error. |
| `repaired` | With `--repair`: objects `restored` and `removed`, and whether `summary.json` was rewritten. |

It exits with 0 without problems, 3 with problems and 1 when it cannot run. `--repair`:

- with `--from PATH` or `--from git:REF`, copies missing and corrupt objects whose content matches their ID from another store or a storage branch (`--from` without `--repair` is an error);
- when no report is broken, removes unreferenced objects older than an hour, since newer ones may belong to a running analysis;
- rewrites a stale `summary.json`.

A report that stays broken needs a new `repometry analyze SHA`.

## Exported inspection details

The Digest's description, keywords and HTTPS homepage come from the first root manifest with usable metadata, in this order: `package.json`, `composer.json`, `pyproject.toml`, `Cargo.toml`, root `.gemspec` files, `pom.xml`. The details also carry the root license file and the SPDX ID that `project-license` found.

A static report's files:

| File | Content |
| --- | --- |
| `summary.json` | A `urn:repometry:schema:viewer-summary:2` object in [compact JSON](#reports-saved-before-080). Commit rows reference authors by position in a shared table and point to each commit's detail file. |
| `details/<sha>-<digest>.json` | One detail file per commit, a version 6 manifest with the path index and a list of page cursors. The decoder also reads versions 2 through 5. |
| `details/page-<digest>.gz` | A gzip member containing one group of path records and its changes over time. |
| `details/rows-<digest>.json` | A legacy version 5 part containing the path records of a keyframe for a run of positions. Keyframes share the parts whose records did not change. |
| `details/paths-<digest>.txt` | The path index of the export. |
| `details/sections-<digest>.json` | Sections shared by inspections with the same profile, components, metric catalog and languages. |
| `details/strings-<digest>.json` | Optional shared string table, referenced through the `urn:repometry:schema:inspection-shared-json:1` wrapper; numeric entries in a wrapper's string table index it. |
| `dependencies/<digest>.tsv` | A dependency index, or a part that indexes share; see [Dependency table format](metrics.md#dependency-table-format). |

Page names use the SHA-256 of their uncompressed UTF-8 bytes. Exports keep an existing page when it decodes to those bytes. Digests in other file names cover the exact stored bytes. Keep the data files and the viewer together.

The path index starts with `urn:repometry:schema:viewer-inspection-paths:1`. The other UTF-8 lines are sorted by path and grouped by directory: `./` starts a directory line, a tab starts a file name in it, and an only child uses its full path. A line's zero-based position after the header is its ID. Backslash escapes a backslash, tab (`\t`), carriage return (`\r`), LF (`\n`), or the leading dot of a path that starts with `./`.

A detail file names its commit in `sha`, the path index in `index`, and its cursors in `pages`. Records use the following keys.

| Record | Holds |
| --- | --- |
| `m`, `d`, `f`, `x`, `g`, `c` | File measurements, directory overrides, functions (`[name, line, complexity]`), findings, diagnostics, coverage. |
| `xo`, `go` | The path's runs of consecutive findings or diagnostics in list order: `[count, next]`, where `next` is the position of the next run's path; the last run is `[count]`. |
| `-1` | Findings and diagnostics without a path. |
| `metrics.*`, `inspection.*` | Whole sections. |
| `sections` | The shared section bundle, when present. |
| `findings`, `diagnostics` | The position of the first run, or `null` for an empty list. `findings` is absent when the report has no finding list. |

The original order of findings and diagnostics follows the runs from the first one; a path's runs are taken in their order. The reader derives directory totals and hotspot ranks from file rows; a detail file stores only the values they cannot reproduce. Coverage keeps hit counts and omits ranges the hits reproduce.

A page decompresses to `[keys, columns, events]`. Records with the same keys store each field in a column. Fixed-width tuples transpose into columns. Ragged arrays store lengths and their concatenated contents. The shape order restores mixed records in their original positions. Each event holds `[set, drop]` relative to the preceding state of that group. A cursor holds the page's SHA-256 and the number of events to apply. Path positions occupy at most sixteen contiguous groups with a minimum span of 1,024 positions. Repository-level records and position -1 occupy one more group. Only the groups touched by a change accumulate events. The writer starts a new base in a group when the next event would exceed its base's serialized length in UTF-16 code units, or after 256 events. A page may contain changes on either side of the requested commit. All records have already passed through the export projection.

Reading any commit requires its manifest, the path index, at most seventeen pages, and at most one shared section file. A dependency inventory and source text have separate, lazy readers. A live server reads only the selected canonical report and returns its index and one base64-encoded gzip page inline. The browser applies the same page decoder in both modes. Stored gzip pages must be served as files with their bytes intact.

### Compact canonical objects and prepared Git reports

This release reads canonical store v4, writes canonical store v3, and exports static reports in v6 by default. Update all readers before a later release begins writing v4.

In v4, identical file data can share one object across paths. Directory blocks carry inventory and file rows up to 8 KiB inline. Larger files use object references. A directory can cut after 8 KiB on a boundary selected by the child name and cuts at 64 KiB when possible. All references for one child stay together. The root has one block. Objects from 256 bytes through 16 MiB use Zstandard frames with a bounded decoded length. IDs digest the uncompressed UTF-8 bytes. Where a row-order list has at least 32 entries, its referenced object stores signed distances from the preceding run end, run lengths, and literal pathless records. The ordered rows and their values round-trip.

For a published report, serve the contents of the HTML export from a static host. Locally, `repometry view --store git:<ref>` can open a canonical store or a prepared HTML export at the root of a Git tree. A canonical ref computes details for the selected revision. A prepared ref reads the exported summary and detail assets directly from the pinned tree and serves the installed viewer. New analyses appear in a prepared ref after the owner updates the export and reopens the viewer. The export source policy still applies. An export that allows local source links can resolve listed paths in an available source repository.
