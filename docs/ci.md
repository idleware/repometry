# Publish metrics from CI

## GitHub Actions

On each push to the default branch, GitHub Actions analyses the commit with your coverage, saves the inspection to a `repometry` branch and publishes the report and badges to GitHub Pages. On each pull request, it reviews the change. Repometry does this for itself with [`repometry.yaml`](../.github/workflows/repometry.yaml), which its [CI workflow](../.github/workflows/ci.yaml) calls after the build; copy it.

## Why a separate branch

The `repometry` branch shares no history with your code and holds only the [store](store.md). Each inspection is a commit there, so your default branch stays untouched. The data keeps the repository's access rules, and anyone who can fetch the repository can open the report:

```sh
git fetch origin repometry
npx repometry view --store git:origin/repometry
```

## Set up

1. Copy [`repometry.yaml`](../.github/workflows/repometry.yaml) to `.github/workflows/` and adapt it:
   - Replace `node packages/repometry/target/main/ts/cli/main.js` with `npx --yes repometry@0.16.16`, and remove the `npm ci` steps. Repometry needs Node.js 24 or later.
   - Download your coverage artifact instead of `build`, and change the `--import` paths. For Go, Python or Cobertura coverage, see [Importing coverage](native-languages.md#importing-coverage).
   - Set the repository variables `GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL`, `GIT_COMMITTER_NAME` and `GIT_COMMITTER_EMAIL`, or write the values in the file.
2. In your CI workflow, upload the coverage from the test job and call the file after it, as below.
3. In the repository settings, under Pages, set the source to GitHub Actions.
4. Push. The first push to the default branch creates the `repometry` branch and deploys the report.

```yaml
name: CI

on:
  push:
    branches: [main]
  pull_request:

permissions: {}

jobs:
  test:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          ref: ${{ github.event.pull_request.head.sha || github.sha }} # a pull request's own head, which the review compares
          persist-credentials: false
      - run: npm ci && npm test # Your tests. They write coverage/lcov.info.
      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
        with:
          name: coverage
          path: coverage/lcov.info
          retention-days: 1

  repometry:
    needs: test
    permissions:
      contents: write # the repometry branch, on a push
      pages: write # the report on GitHub Pages, on a push
      id-token: write # the same
      pull-requests: write # the review comment, on a pull request
    uses: ./.github/workflows/repometry.yaml
```

The report is then at `https://OWNER.github.io/REPO/`, with five badges: `maintainability.svg`, `coverage.svg`, `security.svg`, `legal.svg` and `repometry.svg`. `repometry.svg` shows the lowest measured grade; an unmeasured category shows a gray dash and does not count. Link a badge to its Overview tab with `#overview?area=` and `maintainability`, `coverage`, `security`, `legal`, `digest` or `dependencies`:

```md
[![Coverage](https://OWNER.github.io/REPO/coverage.svg)](https://OWNER.github.io/REPO/#overview?area=coverage)
```

A report shows everything its store holds, and a GitHub Pages site can be public even for a private repository. Keep security, dependency, secret and infrastructure scanner results out of this workflow; import them into a local store instead. See [Private repositories](#private-repositories).

The file has three jobs: `review` on a pull request, and `history` then `pages` on a push. Call the file only for pushes to the default branch.

## On a push

`history` fetches the `repometry` branch, runs the catch-up, analyses the pushed commit with your coverage, builds the report from the whole branch, pushes the new inspections and uploads the report for `pages` to deploy. GitHub Pages serves the report from the deployment, not from a branch; each deployment replaces the previous one and holds every inspection saved before it.

- The checkout needs full history for churn: how many first-parent commits touched each file in the 90 days up to the commit. The [Digest](cli.md#digest) counts also need it; a shallow clone gives none.
- The runner needs no compiler or language tool; Repometry's parsers run inside Node.js.
- A file the parser rejects makes the inspection partial (exit code 2). The job saves it marked as partial, and the log says what is missing. Any other failure fails the run and saves nothing. See [Exit codes](cli.md#exit-codes).

### The queue and the catch-up

One `history` job runs at a time, so two never push from the same tip. Up to 100 wait in arrival order, and none is cancelled. Do not cancel default-branch runs in your CI workflow either.

Each run's catch-up inspects up to 20 earlier first-parent commits. It reuses matching reports and carries imported evidence when refreshing a report under a different profile. The range covers commits whose run failed or was cancelled, commits pushed with `[skip ci]`, and on the first run the history before setup. It stops before the root commit.

A newly caught-up commit has no coverage until a run supplies it. Later catch-up runs retain that commit's imported coverage.

## Permissions and the token

`permissions: {}` removes every permission from the token, and each job asks only for what it needs: the test job `contents: read`, `review` `pull-requests: write`, `history` `contents: write`, `pages` `pages: write` and `id-token: write`.

Your tests and their dependencies run in the test job with a read-only token. Only the steps that fetch, push and comment get the token, and every checkout uses `persist-credentials: false`, so it is never written to disk. `pages` runs only GitHub's deploy action.

Branch rules on `repometry` must let the workflow push. The `github-pages` environment that GitHub creates lets the default branch deploy.

## Forks

A pull request from a fork never stores inspections: its token is read-only, and its unmerged code must not enter the branch history. Do not give it a write token with `pull_request_target`. Its review appears as annotations and in the run summary, but not as a comment, because its token cannot comment.

## Pull requests

`repometry review` compares the merge base with the pull request's head and keeps the issues on the changed lines:

| Group | Holds | Fails the check |
| --- | --- | --- |
| New | Issues the base did not have | yes |
| Worsened | Base issues whose value went up, such as complexity from 17 to 19 | yes |
| Improved | Issues removed, or whose value went down | no |
| Touched | Base issues on these lines, unchanged | no |

An issue keeps its identity through renames and moves within its file. A duplicate shows once, on the copy the change touched. A whole-file issue, such as file complexity, is new when the change crosses the limit and worsened when the file grows past it.

The summary has one line per inspected category, in this order; a line says `not measured` with the reason when an input failed on the changed files:

| Category | Line |
| --- | --- |
| Maintainability | New, worsened and improved issues, and the debt added and removed. |
| Coverage | Changed-line coverage and the minimum, or `not imported`. |
| Security | Findings by group, with levels. |
| Legal | Findings, and up to three dependencies whose license changed. |
| Dependencies | Added, removed and updated packages by lockfile; informational. |

Coverage fails below `minCoverage` (80%) once `minLines` (20) changed lines are measured, and issues fail above `maxNewIssues` (0); set them in `repometry.config.json`. Churn, SBOM imports and single-checkout scanner imports (SARIF, ESLint, OSV) are not compared. The job's result is the check: exit code 0 passes, 3 fails, 2 means a measurement is missing on the head.

`review --ci github` writes annotations on the diff and the run summary. `--markdown PATH` writes the comment, which the workflow posts with `gh pr comment` and updates on every push. A review is never stored. See [Review](cli.md#review) for the options.

The test job checks out the pull request's own head, so the coverage matches the lines the review compares. A coverage gate fed from this job therefore measures that head, not its merge with the base branch; run the gate in its own job when that matters.

When your tests fail, `review` does not run, and the earlier comment, which names the commit it reviewed, stays.

## Private repositories

To keep the report off GitHub Pages, remove the `pages` job, the `report` line and the last step of `history`. The `repometry` branch still keeps the inspections, and you can open them with `view --store git:origin/repometry`. Also change `--source github` to `--source none`, because a browser cannot load private files from GitHub; the report then has no source view.

## Repair a store

`store check` reports missing or damaged objects, and `--repair --from` restores them from another copy. To restore your local `.repometry/` store from the branch:

```sh
git fetch origin repometry
npx repometry store check --repair --from git:origin/repometry
```

Use `--from git:repometry` for a local branch. To check a checkout of the branch, run `npx repometry store check --store .` in it; it reports `summary.json` as `stale`, because the workflow leaves it out and Repometry does not need it. [Checking a store](store.md#checking-a-store) lists every check.


## GitLab CI

Copy [the Repometry template](../.gitlab/repometry.yml) into your project at `.gitlab/repometry.yml` and add it to `.gitlab-ci.yml`.

```yaml
include:
  - local: .gitlab/repometry.yml

repometry-review:
  rules:
    - if: '$CI_PIPELINE_SOURCE == "merge_request_event"'
```

The root file needs the merge request rule to enable merge request pipelines. [GitLab merge request pipelines](https://docs.gitlab.com/ci/pipelines/merge_request_pipelines/#configure-merge-request-pipelines)

The template keeps queued pipelines for pushes to the default branch. If you already define `workflow: rules` in your root file, add `auto_cancel: { on_new_commit: none }` to its rule for those pushes. The history job runs one at a time through its resource group. [GitLab workflow rules](https://docs.gitlab.com/ci/yaml/#workflowrulesauto_cancel)

The jobs use Node.js 24 and a full Git checkout. Pin `npx --yes repometry` in the template to a release that includes the `codequality` reporter. Adjust its stage or artifact dependencies for your pipeline. To add LCOV, pass `--import lcov=coverage/lcov.info` to the current-commit analysis and to the merge request review after downloading coverage for that exact commit.

- In **Settings → CI/CD → Job token permissions**, enable **Allow Git push requests to the repository**. The account starting the pipeline must have push access to the `repometry` branch. The history job runs on default-branch pushes, catches up to 20 earlier first-parent commits, pushes the store, and deploys HTML to Pages. On a self-managed instance, an administrator must enable Pages. [Job token permissions](https://docs.gitlab.com/ci/jobs/ci_job_token/#allow-git-push-requests-to-your-project-repository) · [GitLab Pages](https://docs.gitlab.com/user/project/pages/)
- GitLab compares Code Quality from the merge request source commit with a baseline pipeline on the target branch. Both jobs upload that artifact. Merge requests show the comparison on all tiers, and line markers in the Changes view require Ultimate. Repometry's review also reports worsened findings, which may keep the same Code Quality fingerprint. [GitLab Code Quality](https://docs.gitlab.com/ci/testing/code_quality/)
- To post one review note and update it on each push, add a masked, protected `REPOMETRY_MR_TOKEN` with the `api` scope and access to the project. Use a project access token on Self-Managed or GitLab.com Premium and Ultimate. On GitLab.com Free, use a personal access token for a dedicated account with access to the project. Enable protected resources for same-project merge request pipelines, then protect the trusted source and target branches. Every merge request can still run the review and upload Code Quality with no note token. [Project access tokens](https://docs.gitlab.com/user/project/settings/project_access_tokens/) · [Protected resources in merge request pipelines](https://docs.gitlab.com/ci/pipelines/merge_request_pipelines/#control-access-to-protected-variables-and-runners)

Set the Pages access policy for the intended audience. Both the HTML report and the Code Quality artifact can contain file paths and findings. Keep sensitive checks and imports in a store with matching access restrictions.

To open the GitLab data branch locally, fetch `repometry` and run `npx repometry view --store git:origin/repometry`.
