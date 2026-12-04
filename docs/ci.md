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

The report appears at `https://OWNER.github.io/REPO/` after the next push. Add its badges to your README: `maintainability.svg`, `coverage.svg`, `security.svg`, `legal.svg`, or `repometry.svg` for the lowest grade.

```md
[![Coverage](https://OWNER.github.io/REPO/coverage.svg)](https://OWNER.github.io/REPO/)
```

Pull requests get annotations and one comment, updated on every push. A pull request from a fork gets no comment, because its token is read-only.

## GitLab CI

1. Copy [`.gitlab/repometry.yml`](../.gitlab/repometry.yml) and include it:

   ```yaml
   include:
     - local: .gitlab/repometry.yml

   repometry-review:
     rules:
       - if: '$CI_PIPELINE_SOURCE == "merge_request_event"'
   ```

2. Under **Settings → CI/CD → Job token permissions**, allow Git push requests to the repository.

The report goes to GitLab Pages and the issues to Code Quality. For a review note on merge requests, add a masked, protected `REPOMETRY_MR_TOKEN` variable with the `api` scope.

## Private repositories

The report shows everything in the store, and a Pages site can be public even when the repository is private. To publish nothing from GitHub, remove the `pages` job and the last step of `history`. Anyone with access to the repository can still open the report:

```sh
git fetch origin repometry
repometry view --store git:origin/repometry
```
