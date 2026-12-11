# CI

Repometry keeps its history in a `repometry` branch of your repository. CI adds each commit, publishes the report and reviews pull requests.

## GitHub Actions

1. Copy Repometry's own workflow, adapted to run the published package:

   ```sh
   mkdir -p .github/workflows
   curl -fsSL https://raw.githubusercontent.com/idleware/repometry/master/.github/workflows/repometry.yaml | sed \
     -e 's|node packages/repometry/target/main/ts/cli/main.js|npx --yes repometry|' \
     -e '/npm ci --omit=dev/d' \
     -e 's|name: build .*|name: coverage|' \
     -e 's|target/coverage/lcov.info|lcov.info|' \
     -e 's|\${{ vars.GIT_[A-Z]*_NAME }}|github-actions[bot]|' \
     -e 's|\${{ vars.GIT_[A-Z]*_EMAIL }}|github-actions[bot]@users.noreply.github.com|' \
     > .github/workflows/repometry.yaml
   ```

2. Call it after your tests:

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
             ref: ${{ github.event.pull_request.head.sha || github.sha }}
             persist-credentials: false
         - run: npm ci && npm test # writes coverage/lcov.info
         - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
           with:
             name: coverage
             path: coverage/lcov.info
             if-no-files-found: error

     repometry:
       needs: test
       permissions:
         contents: write # the repometry branch
         pages: write # the report
         id-token: write # the report
         pull-requests: write # the review comment
       uses: ./.github/workflows/repometry.yaml
   ```

   Set the artifact path to your tests’ LCOV file. Keep the artifact name `coverage` and the file name `lcov.info`.

3. In the repository settings, under Pages, set the source to GitHub Actions.

The reusable workflow uses GitHub’s `ubuntu-26.04` runners and `concurrency.queue: max` so history updates can wait their turn. Actionlint 1.7.12 flags both settings in the reusable workflow. [Hosted runners](https://docs.github.com/en/actions/reference/runners/github-hosted-runners), [workflow concurrency](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency), [Actionlint compatibility](https://github.com/rhysd/actionlint/issues/657).

The workflow keeps Repometry’s cache between runs with `actions/cache`, so each report prepares only the new commits.

The report appears at `https://OWNER.github.io/REPO/` after the next push. Add its badges to your README: `maintainability.svg`, `coverage.svg`, `security.svg`, `legal.svg`, or `repometry.svg` for the lowest grade.

```md
[![Coverage](https://OWNER.github.io/REPO/coverage.svg)](https://OWNER.github.io/REPO/)
```

Pull requests get annotations and one comment, updated on every push. A pull request from a fork gets no comment, because its token is read-only.

## GitLab CI

1. Make a runner available that can use the template’s `node:24` image and reach your npm registry. On GitLab Self-Managed, enable [GitLab Pages](https://docs.gitlab.com/administration/pages/) on the instance.

2. Copy [`.gitlab/repometry.yml`](../.gitlab/repometry.yml) into your project and add this to its `.gitlab-ci.yml`.

   ```yaml
   include:
     - local: .gitlab/repometry.yml

   repometry-review:
     rules:
       - if: '$CI_PIPELINE_SOURCE == "merge_request_event"'
   ```

3. Under **Settings → CI/CD → Job token permissions**, enable **Allow Git push requests to the repository**. The history job needs permission to write the `repometry` branch.

4. Push to the default branch and wait for `repometry-pages`. The site appears under **Deploy → Pages**. For Code Quality comparisons, GitLab also needs an artifact from the [target branch’s baseline pipeline](https://docs.gitlab.com/ci/testing/#baseline-pipeline-selection).

To post a review note on same-project merge requests, save an API token with the `api` scope as a masked, protected `REPOMETRY_MR_TOKEN` variable. Both branches must be protected. Enable [access to protected variables in merge request pipelines](https://docs.gitlab.com/ci/pipelines/merge_request_pipelines/#control-access-to-protected-variables-and-runners) and run the pipeline as a user with push or merge access to the target branch. The Markdown and Code Quality artifacts are available without the note token.

## Private repositories

The report shows everything in the store, and a Pages site can be public even when the repository is private. To publish nothing from GitHub, remove the `pages` job and the last step of `history`. Anyone with access to the repository can still open the report:

```sh
git fetch origin repometry
repometry view --store git:origin/repometry
```
