# Store

Repometry keeps its data in `.repometry/`, or in the `repometry` branch that [CI](ci.md) fills.

## Read it

```sh
repometry history                     # every saved inspection
repometry show HEAD                   # one commit's report
repometry show HEAD --files           # the metrics of each file
```

The output is JSON, so build your own tools on it. The files in the store can change between releases. Repometry reads the ones that older releases wrote.

Add `--store` to read another folder or a Git branch, without a checkout:

```sh
git fetch origin repometry
repometry view --store git:origin/repometry
```

## Check and repair

```sh
repometry store check
repometry store check --repair --from git:origin/repometry
```

`--repair` restores missing or damaged data from a copy. If a report stays broken, run `repometry analyze` on that commit again.
