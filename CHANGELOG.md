# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
however this project does not use Semantic Versioning and there are no releases.
Instead this file uses a date-based structure.

## Unreleased

### Added

- `.github/actionlint.yaml` — the actionlint job of `validate-workflows.yaml` accepts the `ubuntu-26.04` runner label. actionlint 1.7.12, the newest release, does not know it and had failed the job on every pull request since #294 moved the jobs to that runner.

- `chart-tests.yaml` — new reusable workflow that runs a repository's chart unit tests with `make helm-test`. CircleCI calls `make test` only through `architect/go-build`, so an app repository without a Go build ran its `helm-unittest` suites nowhere, however many it shipped: `zot` carried 64 and `kagent` 33 that nothing executed. The job needs no cluster, no image and no built chart — it renders the charts under `helm/` and asserts on the rendered manifests — and the `helm-test` target pins the plugin version, so a CI run and a developer's run are the same run. The target exits 0 with a message when a repository carries no suites, so a caller without chart tests stays green. devctl's `chart_tests` workflow template calls it.

- `js-dependency-audit.yaml` — the audit runs on any event the caller passes (push to a branch or tag, schedule, `workflow_dispatch`, pull request), not only on pull requests; the base audit and the PR comment stay pull-request-only and the comment is unchanged. New input `fail_on_level` (`none` by default, so existing callers keep a report that never fails on a vulnerability; `low`, `moderate`, `high` or `critical` fail the job on a vulnerability at or above that level, after the comment, listing them in the job log) and `ignore_file` (`.npm-audit-ignore` by default): time-boxed ignores of `<advisory ID> until=YYYY-MM-DD # <issue URL>` lines; an entry without a date or an issue URL fails the job and an expired one no longer ignores its advisory. A repository that wanted a gate on its default branch, its tags or a schedule had to write its own `npm audit --audit-level` job next to this one. The README documents the workflow with a caller example.
- `check-readme-links.yaml` — new reusable workflow that checks the links of a repository's `README.md` (or the files passed as `files`). `markdown-link-check` checks that every absolute URL answers and that every relative path and `#anchor` resolves inside the checkout; markdownlint rule MD011 catches a reversed link `(text)[url]`, which a link checker passes because the URL inside is valid. The checker configuration lives in `link-check/` in this repository, together with the `package.json` and lockfile that pin the two checkers (installed with `npm ci`, so the versions and their transitive dependencies are fixed here and updated by Renovate), and is checked out next to the caller, so the ignore list (private Giant Swarm repositories, intranet, devportal, Slack, Google Docs, `*.gigantic.io`) is maintained in one place. It is taken from `main` whatever ref the caller pins (`config_ref` overrides this for a pilot of an unmerged branch). With `fail_on_error: true` (the default, for pull requests) the job goes red; with `fail_on_error: false` (for a schedule) the findings are filed as one issue titled `Broken links in README` and that issue is updated on later runs and closed once the links are fixed, because a link that dies when its target moves does not change the README and a pull_request trigger alone never sees it. The issue is filed, updated and closed only from the repository's default branch, which the issue describes: a scheduled run always is on it, and a `workflow_dispatch` on a feature branch only writes the report to the job summary and the artifact, so a manual run on a branch with a clean README cannot close the issue while the default branch is still broken. Prompted by the dead `docs.giantswarm.io` and `helm/<chart>/...` links in several app READMEs found in October 2026. devctl's `check_readme_links` workflow template calls it.
- `trigger-circleci-pipeline.yaml` — new reusable workflow that POSTs to the CircleCI API v2 (`POST /project/gh/<repo>/pipeline`) to start a pipeline for a pull request's head branch. Call it from `on: pull_request: {types: [opened, reopened]}`; CircleCI builds on push only and cannot see the pull-request event under the classic OAuth integration, so without this nothing builds the commit that was pushed before the pull request existed. It needs the `CIRCLECI_API_TOKEN` org secret and fails with an explicit error when that is empty, rather than reporting a green run that built nothing. A pull request from a fork is skipped with a warning, because the API can only trigger a branch of the project itself.
- `semantic-pull-request.yaml` — new optional `types` and `header_pattern` inputs, passed straight through to `amannn/action-semantic-pull-request`. Both default to an empty string, which the action's `parseConfig.js` treats as unset, so a caller that passes neither keeps the action's own defaults. They let a caller accept extra title types, including ones the stock parser cannot read: its `headerPattern` type group is `\w*` and so rejects any hyphenated type such as `feat-rc`.

### Changed

- `create-release.yaml` — only a stable release from the default branch is marked as the repository's "Latest" release. A release from a `release-vX.Y.x` branch was marked "Latest" too, taking it from a newer release on the default branch.
- `update-action-version.yaml` — only a release PR opened from a release branch of the calling repository (`release#...` or `<base>#release#...`) is picked. A fork PR is skipped, because its author chooses both the title the version is read from and the head branch name the bump is pushed to (giantswarm/giantswarm#39472). On a `workflow_run` trigger the PR also has to come from the branch the "Create Release PR" run was for, so two open release PRs no longer make the job skip. The PR list is no longer cut off at 30 open PRs. The version read from the title must be a plain semver with optional pre-release and build metadata, or the job fails before anything is written to `action.yml`. The runs for one release branch take turns, and a run that finds the version already set no longer fails on an empty commit. On a `workflow_run` trigger the job only runs for a successful, push-triggered run in the caller's own repository, and the header documents the same `if:` for callers to put on their job.
- Reduce GitHub App token permissions to the minimum required for `dispatch-update-chart-events.yaml`, `dispatch-update-chart-pr-closed-events.yaml`, `fix-vulnerabilities.yaml`, `release.yaml` and `sync-from-upstream.yaml`.
- `gitops-validate.yaml`, `yaml-diff.yaml` — a pull request from a fork runs these workflows instead of failing (#380, giantswarm/gitops-template#225). `GITOPS_MASTER_GPG_KEY` is now optional: GitHub hands a fork pull request an empty value and treated it as missing, so the call failed before any job started. The caller's tests decide what an empty key means; `gitops-template` skips its kind tests on a fork pull request and fails on an empty key anywhere else (giantswarm/gitops-template#313). A fork pull request's token is read-only, so the steps that find, delete and post PR comments are skipped for it, and the validation log and the diffs go to the job summary with a notice saying why. A pull request whose fork has been deleted counts as a fork pull request. Pull requests from the repository itself and pushes behave as before.
- `gitops-validate.yaml` — the `kubeconform_ver` default goes from 0.4.13 to 0.8.0 and the `dyff_ver` default from 1.7.1 to 1.12.0. `gitops-template` passes neither input, so these defaults are what its CI runs. The flags it uses (`kubeconform -ignore-missing-schemas -schema-location -cache -output text`, `dyff between -s -i -b -g`) are unchanged in the new releases, and both release assets keep the names the download URLs expect. The e2e defaults move too: `clusterctl_ver` from 1.2.0 to 1.14.4, `kind_ver` from 0.12.0 to 0.33.0 and `gitops_flux_app_version` from 1.10.0 to 1.12.2 (`apptestctl_ver` 0.27.0 is already the latest release). clusterctl 1.11 and later speak the CAPI v1beta2 contract, so a caller's e2e suite has to install providers that serve it; `gitops-template`'s rebuild upgrades its suite to match (#377).
- `validate-file-names.yaml` — the checkout no longer leaves the job's token in the repository's git config (`persist-credentials: false`). The job only reads the history to list the added and renamed files, and never pushes (giantswarm/gitops-template#232).
- `validate-workflows.yaml` — Renovate updates the actionlint and shellcheck pins together with their tarball SHA-256 checksums: the `env:` pins carry a `# renovate: datasource=github-release-attachments` comment and the full release tag, and a new `FOO_VERSION`/`FOO_SHA256` `customManagers` entry in `renovate.json5` lets that datasource carry the checksum of the same asset forward. The yamllint image is pinned by tag and digest in a `YAMLLINT_IMAGE` env var, like the zizmor image, so the existing docker manager updates it. The two checksum-pinned tools never automerge: a checksum Renovate cannot map is carried over unchanged and only the job's `sha256sum -c` catches it, and `main` requires no status check, so GitHub auto-merge would merge a red PR after one approval. The same manager picks up `GO_VERSION` in `create-release.yaml`, whose `# renovate:` comment the `version:` manager never matched.
- `check-readme-links.yaml` — ignore GitHub `/stargazers` pages. They answer 404 to anonymous requests.
- `issue-to-customer-board.yaml` adds the issue as the `giantswarm-project-automation` App: callers pass `PROJECT_AUTOMATION_CLIENT_ID` and `PROJECT_AUTOMATION_PRIVATE_KEY`, and the job mints an installation token narrowed to `issues` read and `organization_projects` write. `ISSUE_AUTOMATION`, architectbot's token, is now optional and used, with a warning, only by a caller that passes no App credentials (one of the two App secrets alone, or none at all, fails the job), so the generated customer-repository callers keep working until devctl regenerates them (giantswarm/giantswarm#38800).
- `fix-vulnerabilities.yaml` — runs `nancy-fixer` 0.11.0, which never adds a `go.mod` replace directive; the weekly remediation no longer breaks `go install` of a CLI.
- `create-release.yaml`, `create-release-pr.yaml`, `update-chart.yaml` — push, tag, create releases and open PRs as the `giantswarm-release` GitHub App instead of the shared taylorbot user (giantswarm/giantswarm#2280). New secrets `RELEASE_BOT_CLIENT_ID` and `RELEASE_BOT_PRIVATE_KEY` (org secrets), required in practice and declared `required: false` only so that a missing one gets the workflow's own error naming the fix: each job that writes mints a short-lived installation token for the calling repository with `actions/create-github-app-token` and commits as `giantswarm-release[bot]`. Like the taylorbot PAT, and unlike `GITHUB_TOKEN`, the App token's pushes, PRs and releases trigger the caller's other workflows. Each token only gets the permissions its job needs; the App must be installed with Contents, Pull requests and Issues read and write, or minting the token fails. A credentials check in `gather_facts` (in `create-release.yaml` only for release commits, in `update-chart.yaml` only when the run does not skip) fails the run right away when either App secret is missing. Pushes authenticate as `x-access-token`, which an App token requires. The `Create and upload build artifacts` job no longer exports the taylorbot PAT as `GITHUB_TOKEN`: none of its steps read it, and no caller found by code search sets `build-release-artifacts: true`.
- `sync-from-upstream.yaml` — passes `RELEASE_BOT_CLIENT_ID` and `RELEASE_BOT_PRIVATE_KEY` through to `update-chart.yaml` and checks them in `check-lock`, before `prepare-update-branch` force-pushes the update branch.
- `validate-workflows.yaml` — the zizmor job now fails when zizmor reports a `template-injection` finding in `.github/workflows` (run with `--persona regular`). Every other finding stays report-only and is still uploaded to the Security tab, which now runs before the gate so a failure does not skip it. Renovate bumps the pinned zizmor image through a new `customManagers` entry in `renovate.json5`. The workflows no longer carry any such finding, so this keeps `${{ }}` expressions from coming back into `run:` scripts.

### Removed

- `create-release.yaml`, `create-release-pr.yaml`, `update-chart.yaml`, `sync-from-upstream.yaml` — the fallback to the taylorbot token (giantswarm/giantswarm#2280). An old caller, such as a release branch whose generated workflow still passes only `TAYLORBOT_GITHUB_ACTION`, fails with an error naming the fix. The secret stays declared, unused, so such a caller reaches that error instead of failing GitHub's secret validation.
- `sync-from-upstream.yaml` — drop the `helm_values_schema_json_version` input and the helm plugin cache/install steps it fed. Since devctl#2182 the `helm-schema-<chart>` pre-commit hook pins and installs its own generator through `additional_dependencies`, so the plugin is not used by anything and the input has nothing left to feed. No caller passes the input today, and devctl no longer generates it, but a hand-written caller that still passes it fails on an undeclared input: drop it, or regenerate `zz_generated.sync_from_upstream.yaml` with current devctl. A repository whose `.pre-commit-config.yaml` still carries the pre-#2182 hook -- the one that calls `helm schema` behind a `helm plugin list` guard -- has to regenerate that file too, because nothing installs the plugin for it any more. `kyverno-crds` and `security-profiles-operator-app` are the two left; their sync runs already fail on the `if ! diff -u` shape check from #296, so this change does not alter their outcome.

### Fixed

- `gitops-validate.yaml` — the `validate` and `get-diff` jobs no longer fail with `Argument list too long` on a large validation log or rendered-manifest diff, and `get-diff` diffs against the pull request's base branch instead of `main` (#388). Both jobs passed their whole output to the comment action as an input, which the runner passes as an environment variable, and Linux caps a single one at 128 KiB, so the action's process could not start; the fork path's `VALIDATION_LOG` and `DIFF_LOG` variables had the same limit. The output is now written to a file and posted from it. Output longer than one comment holds (65,536 characters) is split at line boundaries across as many comments as it needs, each headed e.g. `Validation output log (part N of M)`; output that fits in one comment looks as before. Every part of the previous comment is deleted before the new ones are posted. Validation passes or fails the job as before. On a fork pull request the full output goes to the job summary as before; output bigger than a job summary holds (1 MiB) is uploaded as the `validation-output-log` or `rendered-manifest-diff` artifact, and the summary shows its start and says so. Diffing against `main` made every pull request into another branch show everything that branch had diverged from `main`, which on a long-lived integration branch is the whole branch.
- `gitops-validate.yaml` installs apptestctl 0.27.0 by default instead of 0.18.0. Older versions install app-operator 6.7.0 and chart-operator 2.35.0, which the control-plane-catalog index no longer lists, so the e2e test failed with `Cannot bootstrap app platform`. It downloads the plain `apptestctl-linux-amd64` release asset instead of the `.tar.gz`, which apptestctl releases no longer include from 0.27.0 on. The plain binary is attached to every release from 0.26.0 on.
- `validate-changelog.yaml` — fix the `actions/github-script` pin comment to read `# v9.0.0` instead of `# 9.0.0`.
- `chart-tests.yaml` — installs `gitsemver` before `make helm-test`. The generated `Makefile.gen.go.mk` derives `VERSION` from `gitsemver get` and, since devctl#2848, stops make when it is empty, so every chart-tests run on a repository with a Go Makefile failed with `VERSION is empty` on a runner without the binary. The checkout fetches the full history, because `gitsemver get` resolves the version from tags and fails on a shallow clone.
- `update-chart.yaml` — the `Gather facts`, `Check if PR exists`, `Run update`, `Push changes`, `Ensure automated-update label exists` and `Update PR` steps take the branch, base ref, repository, repo name and actor through `env:` and read them as quoted shell variables, instead of expanding `${{ }}` into the script. A git ref name may contain `$`, `(`, `)` and backticks, which the shell ran, and `Check if PR exists` runs with the release token in `GITHUB_TOKEN`. The `#` split of the base branch and the job outputs are unchanged. zizmor's template-injection findings for the workflow drop from 9 to 0.
- `sync-from-upstream.yaml` — the `sync-and-update` push to the update branch no longer fails with "fetch first" when the branch moved while the job ran. Until the update PR is open, the push in `call-update-chart` triggers the repository's own push-triggered `update-chart` caller, which runs `make update-chart` and pushes a commit on top while `sync-and-update` is still in pre-commit. A rejected push now fetches the branch and, when it only moved forward from the commit the job checked out, rebases the sync commits onto it and pushes again, up to three times. A branch rewritten by a newer push-triggered sync run, a rebase conflict, or a push failure other than a non-fast-forward rejection still fails the job, so nothing is overwritten. A run with nothing to commit no longer pushes at all.
- `sync-from-upstream.yaml` — runs on the same update branch no longer race: a concurrency group keyed on `update_branch` with `cancel-in-progress` lets a newer run replace the one still going. A push to a Renovate branch while a run was in progress (Renovate rebasing, or `helm-docs-regen` committing the regenerated README to it) started a second run that rebuilt the update branch with `git checkout -B` and force-pushed it, and the older run's final push from `sync-and-update` was rejected with `fetch first` (seen in `release-automation-sandbox` on 2026-10-20, giantswarm/giantswarm#2280). A push run rebuilds the update branch from its Renovate branch, so what it cancels was going to be replaced anyway: an older push run, a manual dispatch's merge of `main`, or the sync of another Renovate branch, whose bump comes back with that branch's next push. Cancelling the run cancels the whole caller run; devctl's generated caller has no other job. `update-chart.yaml` gets no group of its own: the nested call already runs inside this one, and a group there would also take in the push-triggered `update-chart` callers and could cancel or deadlock the nested call.
- `cluster-values-validation.yaml` — skip manifests whose App chart is `release-<provider>` (mctl-generated MCs) with a notice instead of failing with "Release file not found for provider release-aws"; `mctl validate` covers them. `cluster-<provider>` manifests are validated as before.
- `create-release-pr.yaml` — the `check_skip` guard against the job running on its own push works for the first time. Release branches carry `#` (`main#release#patch`), and the compare call put the branch name unencoded into the URL, everything from the first `#` on was dropped as a URL fragment and GitHub compared the base with itself: always 0 commits ahead, so the `Release-Workflow-Run:` trailer was never checked. The branch and base are now encoded, and the compare and commit lookups fail the step on an error instead of reading it as "no result" (`2>/dev/null || echo "0"`), like the open-PR check since giantswarm/giantswarm#2280. A branch with a single `#` and no base from the push event skips the compare, as before.
- `create-release.yaml`, `create-release-pr.yaml`, `update-chart.yaml` — the git identity of the `giantswarm-release` App is looked up at runtime from the token's App slug (`gh api /users/<slug>[bot]`) instead of hardcoding the bot user id in five places.
- `update-chart.yaml` — the `Create update PR` checkout uses `persist-credentials: false`. The persisted `GITHUB_TOKEN` header took precedence over the token in the push URL, so the update branch was pushed as `github-actions[bot]`, and that push did not trigger CI on the update PR.
- `create-release.yaml` — the second `Checkout code` step of `gather_facts` uses `persist-credentials: false`. The job only reads `project.go`.
- `create-release.yaml` — the step that enables auto-merge on the `project.go` version bump pull request looks the pull request up by its branch name. `gh pr merge` was given the full ref `refs/heads/<branch>-version-bump`, found no pull request for it and only warned "Auto-merge not allowed", so every bump PR waited for someone to merge it by hand. The warning now names the branch and no longer blames the repository settings for every error.
- `update-chart.yaml`, `create-release-pr.yaml` — the check for an already open pull request lists the branch's open pull requests (`gh pr list --head`) and fails the step, and with it the run, when it cannot read them. It read every error as "no PR": with the `giantswarm-release` App token, which lacked Contents read for `gh pr view` in `update-chart`'s `gather_facts`, the run started by the workflow's own push ran `make update-chart` again and pushed again (the `Chart.lock` timestamp changes on every `helm dependency update`), without end. That token now gets Contents read; `create-release-pr`'s already had it.
- `create-release-pr.yaml` — the `Create release PR` job no longer runs after `gather_facts` or `prepare_release_pr` failed, or after the run was cancelled. Its `always()` let it start with empty outputs, check out the default branch and try to push, or open a backstage release PR without the packaging commit.
- `check-readme-links.yaml` — status badges no longer fail the check. `link-check/markdown-link-check.json` ignores CircleCI badge and status URLs (`https://circleci.com/gh/…`, `https://dl.circleci.com/status-badge/…`), which answer `404` to an anonymous fetch for a private project and for one CircleCI no longer builds, and `img.shields.io`, whose occasional `408` reddened pull requests that never touched the README. A badge is not a link a reader follows for content; a real dead link still fails.
- `check-readme-links.yaml` — the report job files, updates and closes no issue on an archived repository. Such a repository is read-only and nobody can fix its links there; the run's job summary says why no issue was filed.
- `check-readme-links.yaml` — the `# shellcheck disable=…` directives carry their reason as a second comment (`# shellcheck disable=SC2086 # reason`). The `-- reason` trailer is not ShellCheck syntax: ShellCheck 0.11 reported SC1072/SC1073 on each and the directives disabled nothing.
- `validate-workflows.yaml` — new `actionlint` job runs actionlint 1.7.12 with ShellCheck 0.11.0 over every workflow. Every actionlint check and every ShellCheck error that stops a script from parsing fails the pull request; the SC2xxx style findings are ignored until the older workflows are cleaned up. The YAML validation step quotes its variables and groups its summary output.
- `selftest-check-readme-links.yaml` — new self-test that calls `check-readme-links.yaml` on a fixture of CircleCI and shields.io badges with the link-check configuration of the commit under test.
- `check-readme-links.yaml` — a link whose server answers `5xx` no longer fails the check. A `5xx` says the server is unavailable for the moment (github.com answers `503` for an existing blob page now and then; three reruns of one pull request's check failed on a changing set of such pages while the same URL answered `200` by hand), not that the link is dead, which is a `404`. `markdown-link-check` retries `429` only, so the `Check links` step repeats the run while a `5xx` is among the findings, as often and as late as the configuration's `retryCount` and `fallbackRetryDelay` say, and a `5xx` that outlasts the retries is a `::warning::` annotation instead of a failure. The codes are not added to `aliveStatusCodes`, which would hide them from the retry and from the log. A `404` still fails.
- `js-dependency-audit.yaml` — detect the Yarn version from the Yarn that actually runs (`yarn --version` in the project, which follows `packageManager` and `yarnPath`) instead of from the presence of `.yarnrc.yml`. A Yarn 1 project with a `.yarnrc.yml` was treated as Yarn Berry, Yarn 1 ran `yarn npm audit` (`Command "npm" not found`), and the check passed without having audited anything. The job now also fails, after posting the comment, when the PR head's audit did not run: no Yarn version could be resolved, the output is empty (except Yarn Berry's empty output with exit 0, which means no findings) or unparseable, or it is not a completed audit's report (npm/pnpm without `vulnerabilities`/`advisories`, Yarn 1 without `auditSummary`, Yarn Berry without advisory lines). Vulnerabilities themselves still never fail the job.
- `cluster-values-validation.yaml` — no longer fails when no `cluster-app-manifests.yaml` differs from `main`. The step runs under `bash -e`, so the `grep` that finds nothing exited 1 and killed the job before its own "No relevant modified values files detected" exit-0 branch. A caller's push `paths` filter compares against the previous remote head, while this job diffs against `main`, so the filter can fire with nothing to validate, for example on a force-push after rebasing onto `main`. Deleted manifests are no longer listed either, so removing a cluster's `cluster-app-manifests.yaml` does not fail the validate step on a file that is not in the checkout. The pattern is now anchored and matches the exact file name under `management-clusters/<cluster>/`, so a stray `cluster-app-manifests.yaml.orig` or a copy outside `management-clusters/` is not validated.
- `sync-from-upstream.yaml` — a Renovate rebase of the vendir branch no longer reverts the Giant Swarm delta on the open sync PR. Every rebase re-runs `vendir sync` and rewrites the vendored files without the delta. The workflow merged that into the existing update branch with `-X theirs`, and `update-chart.yaml` skipped `make update-chart` because the PR was already open, so the delta was lost (giantswarm/kagent's sync PR lost its team label and failed `verify`), with one merge commit stacked per rebase. A push now rebuilds the update branch from the Renovate branch, and `make update-chart` runs on every sync. A commit pushed to the update branch by hand is replaced by the next rebase, so a lasting change belongs in the repository's sync patches. A manual dispatch still merges into the existing update branch.
- `update-chart.yaml` — new optional `update_existing` input (default `false`): run `make update-chart` and push even when the branch's PR is already open, and only skip opening the PR. `sync-from-upstream.yaml` sets it. A push-triggered caller keeps the old behaviour, so a push to the branch once its PR is open does not run the update again. A run where `make update-chart` changes nothing no longer fails on an empty commit.
- `create-release.yaml` — the `Create release branch` job no longer runs a separate `git fetch --all`. The checkout uses `persist-credentials: false`, so that fetch ran without credentials and failed on every new minor or major release of a private repository (`could not read Username`), leaving the job red and no `release-vX.Y.x` branch. The checkout's `fetch-depth: 0` already fetches every branch and tag with its own token. The existing-branch check now looks at `origin/release-vX.Y.x`, the branch the checkout fetched, so an existing release branch is detected instead of pushed again.
- `sync-from-upstream.yaml` — a chart whose `.pre-commit-config.yaml` carries devctl's `helm-schema-<chart>` hook gets its `values.schema.json` from that hook's own pipeline instead of `shield-schema-gen`: its pinned `additional_dependencies` and its script up to the final diff, writing the result. The hook only verifies, so it could not repair schema-gen's output, and every sync PR of such a repository failed its own pre-commit check (the app-platform keys went missing). Repositories without the hook keep schema-gen.
- `fix-vulnerabilities.yaml` — set the PR title on every run, not only when the PR is created. The step force-pushes the branch and then skipped `gh pr create` for an already open PR, so a long-lived remediation PR kept the title it was opened with. PRs created before the Conventional Commits title landed stayed on `Remediate Nancy findings on <branch>` and failed `semantic-pull-request` forever, while their content was refreshed on every run.
- `sync-from-upstream.yaml` — fail the `Detect chart directory` step with an explicit error when no chart directory can be resolved, instead of letting the following `yq` call die on `/Chart.yaml: no such file or directory`.
- `sync-from-upstream.yaml` — validate the `chart_dir` input in the `Detect chart directory` step: a value that is absolute, contains empty, `.` or `..` components, or is not a directory with a `Chart.yaml` fails with an error that names the passed value and the expected form (`helm/myapp`). A trailing slash is stripped so the later `git show origin/main:<chart_dir>/...` comparisons and the `values-sync`/`schema-gen` container paths keep working.
- `update-chart.yaml` — new optional `chart_dir` input (e.g. `helm/myapp`) that selects the chart directly instead of resolving it from the repository name. The value is checked with the same rules as in `sync-from-upstream.yaml` and must be a directory under `helm/` that contains `Chart.yaml`. `sync-from-upstream.yaml` passes its own `chart_dir` through, so a repository whose chart is not named after it no longer fails in the `call-update-chart` job before the sync runs.
- `sync-from-upstream.yaml` — skip both `values-sync` steps when the chart's `Chart.yaml` declares no dependencies. The tool reconciles a wrapper chart's values against its subcharts and exits 1 with "no dependencies found" otherwise, which failed the whole sync job for flattened charts such as giantswarm/agentgateway; the drift report and the PR body are unaffected for charts that do have dependencies.
- `sync-from-upstream.yaml` — when `chart_dir` is not passed, resolve the chart from the repository name (`helm/<repo>`, then `helm/<repo minus -app>`) like `update-chart.yaml` does, and fall back to a sorted `find` only when neither exists. The previous unsorted `find | head -1` picked an arbitrary directory in repos that ship a companion chart next to the main one (e.g. `helm/kagent` and `helm/kagent-crds`), so `values-sync` and `schema-gen` could run against the wrong chart and strip the app-platform keys from its schema.
- `sync-from-upstream.yaml` — bump the `helm_values_schema_json_version` default to `2.6.0`, matching devctl's pre-commit workflow template. At `2.5.0` a consumer that does not pass the input regenerated `values.schema.json` with the older plugin, and its own pre-commit check then rejected the sync PR.
- `sync-from-upstream.yaml` — track the `helm_docs_version` and `helm_values_schema_json_version` input defaults with Renovate. The existing custom manager only matches `version:` keys, so these tool versions drifted silently until a consumer's pre-commit check went red.
- `update-chart.yaml` — no longer re-runs `make update-chart` on its own push. sync-from-upstream's call pushes the update commit to the update branch before it opens the PR, and that push triggered the repository's push-triggered `update-chart` caller, which ran the update again and pushed a second commit that only changed the `Chart.lock` timestamp. That push raced `sync-and-update`'s push and, with no retry of its own, could go red. The update commit now carries an `Update-Chart-Workflow-Run:` trailer, like `Release-Workflow-Run:` in `create-release-pr.yaml`, and `gather_facts` skips a push to the update branch whose head commit carries it and is new to the repository (so pushing a `main` whose tip came from a squash-merged update PR still runs the update). A push that deletes the branch is skipped too, instead of failing at checkout. The head commit is read from the push payload, and a push without one fails the step instead of counting as "no trailer". Dispatched runs and sync-from-upstream's own call (`update_existing`) are not affected.
- `sync-from-upstream.yaml`, `create-release-pr.yaml`, `create-release.yaml`, `dispatch-update-chart-events.yaml`, `fix-vulnerabilities.yaml`, `helm-render-diff.yaml`, `publish-techdocs.yaml`, `update-action-version.yaml`, `validate-changelog.yaml`, `validate-file-names.yaml` — `run:` scripts (and the `github-script`, `mathiasvr/command-output` and `mikefarah/yq` steps that run their input as code) take refs, versions, step outputs, file names and context values through `env:` and read them as quoted variables, instead of expanding `${{ }}` into the script. A git ref name may contain `$`, `(`, `)` and backticks, which the shell ran; several of these steps run with the release token: the `gh pr edit` of `sync-from-upstream`, the pushes to the release branch in `create-release-pr`, and the version-bump push and PR in `create-release`. `update-action-version` passed a version cut from an open PR's title to the yq action, which `eval`s its `cmd`. `validate-file-names` echoed the changed file names into the job summary script. `architect prepare-release` gets `--organisation` and `--project` as separate quoted arguments instead of the job-level `architect_flags` string, and the yq version updates use `strenv()`; the files they write are unchanged. In `sync-from-upstream` the lookup of the pre-commit `helm-schema-<chart>` hook matches the id with yq `strenv()`, and the copy of the regenerated schema gets the chart directory from the environment, instead of splicing both into the yq expression and the `sh -c` script. zizmor's template-injection findings for these workflows drop from 52 to 0.

## 2026-08-27

### Added

- `sync-from-upstream.yaml` — add a `ci/version-locked` label to the `main#update-chart` PR to block future renovate updates to the branch.
- `sync-from-upstream.yaml` — detect version changes in non-helm-subchart vendir entries. Previously only helm subchart dependencies listed in `Chart.yaml` were reflected in the PR and changelog, any additional vendir directories were silently ignored. The new pass iterates every directory in `vendir.yml` that is not under `<chart_dir>/charts/`, and uses `git.ref` / `githubRelease.tag` / `helmChart.version` to detect version changes. The changelog now lists all updated dependencies, and the PR title is updated to include the names of the changed dependencies.

## 2026-08-19

### Fixed

- `gitops-validate.yaml` — pass `GITHUB_TOKEN` to the `run tests` step. The ATS tests run `clusterctl init`, which resolves CAPI provider versions through the GitHub releases API. Unauthenticated that is 60 requests per hour shared across every GitHub-hosted runner on the same egress IP, and `clusterctl` surfaces exhaustion as the misleading `failed to find releases tagged with a valid semantic version number`, which then fails as `Exception: Cannot bootstrap CAPI`. This made `test_on_kind` flaky in the one consumer of this workflow, `gitops-template`: 3 of the last 20 runs on ordinary branches failed, and 2 of 5 on `teams-alignment-branch`, blocking its open align PR. The job already declares `permissions: contents: read`, so the token needs no new scope.

## 2026-08-05

### Added

- `selftest-json-schema-validation.yaml` — new check that runs `json-schema-validation.yaml` itself against a fixture chart in `helm/selftest-cluster-app/` on pull requests that touch it. Renovate bumping `verify-helm-schema` to v2.6.2 broke every cluster app repo because schemalint's release assets changed from tarballs to raw binaries while its action still requested the tarball URL; nothing here could catch that, since this repo is consumed at `@main` and its only checks are static.

### Changed

- `json-schema-validation.yaml` — both `actions/checkout` steps now set `persist-credentials: false`, per the repository's action rules. Neither job uses git.

## 2026-08-06

### Added

- `create-release-pr`: Use `.github/release-pr-body.md` as the release PR body when a repo ships that file. Release PRs were created with an empty body, so repos whose CI is triggered from the PR body - such as Tekton's `/run cluster-test-suites` - never ran their tests on a release PR unless someone remembered to comment. Repos without the file keep an empty body. Towards https://github.com/giantswarm/roadmap/issues/4334

## 2026-08-05

### Fixed

- `create-release.yaml`, `create-release-pr.yaml` — install `gitsemver` from its raw
  `gitsemver-linux-amd64` release asset instead of the legacy
  `gitsemver-v<version>-linux-amd64.tar.gz`. Those tarballs are only built by this repo's own
  `create_and_upload_build_artifacts` job, which requires the caller to pass
  `build-release-artifacts: true` — and `giantswarm/gitsemver#260` removed that input. The pinned
  v2.0.1 predates the removal so it still ships both asset names, but the next gitsemver release
  would have 404'd every release workflow in the org. This is the same failure that broke
  `schemalint`'s action at v2.6.2.

## 2026-07-29

### Fixed

- `update-chart.yaml` — create the `automated-update` label before opening the PR, so `gh pr create` no longer fails in repositories where the label is missing.

## 2026-07-23

### Changed

- `sync-from-upstream.yaml` — bumped the `shield-values-sync`, `shield-schema-gen`, and `shield-changelogger` tool images to `0.0.6`.
- `sync-from-upstream.yaml` — the update branch is now based on the _entire_ upstream (Renovate) branch instead of cherry-picking only `vendir.yml`. `prepare-update-branch` merges the whole renovate branch into `update_branch` (preferring the upstream side on conflict), so non-`vendir.yml` changes made on that branch are carried into the sync PR while changes already on `update_branch` are preserved.

## 2026-07-22

### Fixed

- `semantic-pull-request.yaml` - fix the case where the required check doesn't run on `merge_groups`.

## 2026-07-15

### Fixed

- `create-release.yaml` / `create-release-pr.yaml` — fix a bug in the `install-binary-action` step that resulted in a double-`v` prefix in the `gitsemver` version.

## 2026-07-14

### Changed

- `create-release-pr.yaml` — bumped `architect` to `v8.3.0`, which aggregates release-candidate changelogs when promoting to a stable release. On an RC → stable promotion, `architect prepare-release` now merges every `## [X.Y.Z-rc.N]` section into the promoted stable section, so the GitHub release page (built from that version's section) shows the full change set instead of the often-empty delta. No workflow logic is needed — the behavior lives in the binary that already writes `CHANGELOG.md`.

## 2026-07-07

### Fixed

- `fix-vulnerabilities.yaml` — the nancy remediation job no longer fails to push when a previous run's PR is still open. The stable, regenerated `remediate-vulnerabilities-<base>` branch had divergent history, so the plain push was rejected. Dropped the silently-failing `git pull`, switched to `git push --force`, and made `gh pr create` idempotent.

## 2026-07-06

### Fixed

- `sync-from-upstream.yaml` — the dependency-version detection step now falls back to a subchart's `version:` field when `appVersion:` is not set, instead of skipping the dependency. Subcharts vendored without an `appVersion` (e.g. `giantswarm/kyverno-crds`) were always reported as "No version change", so `CHANGELOG.md` was never updated by the automated upstream-sync PR. Extraction also tolerates a trailing `# VERSION` comment on the `version:` line.

### Changed

- `sync-from-upstream.yaml` — the automated PR title now names the updated dependencies instead of a static "automated update from upstream". A single change reads `chore(chart): update <dep> to <version> from upstream`; two or three list the names; more than three collapse to `chore(chart): update N dependencies from upstream`.

## 2026-07-02

### Added

- `gitops-validate.yaml` — new reusable workflow for validating GitOps repositories built from `giantswarm/gitops-template` (runs pre-commit, `./tools/test-all-ff validate`, a rendered-manifest `dyff` comment, and the `tests/ats` kind e2e). Consolidates CI that was previously hand-maintained in each consumer's `validate.yaml`/`basic.yml`; all actions are on current node24 releases and SHA-pinned. Consumers call it with `uses:` and pass the `GITOPS_MASTER_GPG_KEY` secret.

### Changed

- `yaml-diff.yaml` now posts its `dyff` output inside a ` ```diff ` fenced block so GitHub colourises it — removed values render red, added values green, and each file gets a `@@ … @@` header. dyff's go-patch `-`/`+` markers are moved to column 0 (indentation preserved after the marker) so the highlighter picks them up; the rewrite only reorders leading whitespace, so the comment-size truncation limits are unaffected. dyff's own ANSI colour stays disabled (comments can't render it). Requested in giantswarm/roadmap#4121.

## 2026-06-30

### Fixed

- `yaml-diff.yaml`'s `should_exclude()` now correctly excludes the default `**/*.enc.yaml` (SOPS) pattern. Patterns containing a `/` but not ending in `/**` fell through to a quoted, non-glob exact-match comparison that never matched, so SOPS-encrypted files were diffed and their contents posted as PR comments — the opposite of the documented default. A new matcher branch handles the `**/<glob>` shape by matching `<glob>` against the basename at any depth. Verified end-to-end against giantswarm/gitops-template#136.

## 2026-06-24

### Security

- Fixed a GitHub Actions script injection (CWE-94) in the `debug_info` "Print github context JSON" step of `create-release.yaml`, `create-release-pr.yaml`, `update-chart.yaml` and `ensure-major-version-tags.yaml`. Reported via giantswarm/giantswarm#36940. Special thanks to @sumitshah00 for reporting this vulnerability.

### Added

- `validate-workflows.yaml` now runs a report-only [`zizmor`](https://github.com/zizmorcore/zizmor-action) security scan on this repository's own workflows. It uploads findings to the GitHub Security tab (code scanning) for visibility but does not block PRs (`continue-on-error: true`), so regressions of the script-injection class above are surfaced even though CodeQL did not catch them.

## 2026-06-03

### Fixed

- `create-release.yaml` now marks release-candidate releases (`vX.Y.Z-rc.N`) as GitHub pre-releases by passing `prerelease` to `ncipollo/release-action`, derived from the existing `gather_facts.is_rc` output. Previously RC tags were published as full releases and could become the repo's "Latest release".
- `validate-changelog.yaml` now recognises release-candidate branches. It parses the release token from the segment after the last `#` (mirroring `create-release-pr.yaml`) instead of pattern-matching the whole branch, so it accepts the RC bump tokens (`major-rc`, `minor-rc`, `patch-rc`, `rc`, `rc-release`) and explicit RC versions (`#v1.2.3-rc.4`) in addition to the stable tokens. The changelog version regex now allows an optional `-rc.N` suffix. As a side effect this also fixes the prefix-less `release#<token>` naming scheme, which the previous `*#release#<token>` patterns never matched.
- `create-release-pr.yaml`'s `check_skip` step no longer false-positively skips when an RC (or any) release branch is pushed from a base-branch HEAD that already carries a `Release-Workflow-Run:` trailer from a previous release. The trailer check now only applies when the release branch is actually ahead of the base (i.e., the workflow already committed to it), so freshly-pushed RC branches like `main#release#minor-rc` correctly proceed to create the release PR.
- `create-release.yaml`'s `create-release-branch` job now pushes the new long-lived maintenance branch using the `TAYLORBOT_GITHUB_ACTION` token (same authenticated remote URL pattern used by every other push in the file), rather than a bare `git push origin` that silently fails when `persist-credentials: false` is set. This bug was pre-existing on `main` and would have silently skipped release-branch creation on every minor/major release.

## 2026-06-01

### Changed

- `create-release-pr.yaml` and `create-release.yaml` install [`giantswarm/gitsemver`](https://github.com/giantswarm/gitsemver) `v1.1.2` via `giantswarm/install-binary-action` (the same mechanism already used for `architect` and Renovate-tracked), replacing the short-lived local composite action `.github/actions/gitsemver-install`. A local composite referenced as `uses: ./.github/actions/...` does not resolve inside a reusable (`workflow_call`) workflow — the runner looks the path up in the **caller** repository's checkout, not in `github-workflows` — so it failed for every consumer of these workflows. `v1.1.2` also fixes the `gitsemver --version` self-info flag, which the install step's smoke test now uses. This aligns these workflows with `architect-orb` v9.0.0, where `gitsemver` is the single source of git-based semver.
- `create-release.yaml`'s build-artifacts job keeps installing `architect` purely as a transition aid: consumer Makefiles still on the pre-gitsemver `devctl` template stamp release artifacts with `VERSION := $(shell architect project version)`. `devctl`'s current `Makefile.gen.go.mk` template uses `gitsemver version` (already installed in that job), so the `architect` install becomes removable once all consumers regenerate their Makefile. No version or git tag in these workflows is produced by `architect` — `gitsemver` is the sole source (`architect prepare-release` only consumes the already-resolved `--version`).

### Removed

- `create-release.yaml` no longer installs the `architect` binary in the `update_project_go` job. It was installed but never invoked — the post-release `-dev` bump of `project.go` is computed entirely with `gitsemver next patch` plus a `sed` rewrite.
- `create-release.yaml` drops the leftover `needs.gather_facts.outputs.ref_version != 'true'` guards on the `update_project_go` job and the `Ensure correct version in project.go` step. The `ref_version` output was removed together with the legacy reference-version handling, so the guards always evaluated truthy and only obscured the real conditions.

## 2026-05-29

### Added

- Add reusable workflow `yaml-diff.yaml`. Posts a semantic YAML diff (via `dyff`) of source files changed in a PR as a sticky PR comment. Key reordering without value changes is ignored, so reviewers see only meaningful changes. Companion to `helm-render-diff.yaml` (which diffs rendered Helm output rather than source). Shares the `/no_diffs_printing` opt-out with the helm workflow. Enables consumers to drop alphabetical-key-ordering enforcement from their YAML linters without losing diff readability (see [giantswarm/roadmap#4121](https://github.com/giantswarm/roadmap/issues/4121)).

## 2026-05-28

### Added

- `create-release-pr.yaml` accepts new bump tokens on the trigger branch (`branch#<token>`): `patch-rc`, `minor-rc`, `major-rc`, `rc`, `rc-release`. They are passed verbatim to `gitsemver next` and produce release-candidate versions like `v1.3.0-rc.1`, `v1.3.0-rc.2`, then `v1.3.0` via `rc-release`. The existing `patch` / `minor` / `major` tokens continue to work unchanged.
- `create-release.yaml` exposes a new `is_rc` output on its `gather_facts` job (true when the released tag is an RC per `gitsemver validate --type rc`).

### Changed

- `create-release-pr.yaml` now computes the next version with `gitsemver next <token>` instead of the inline `gh api releases/latest` + manual increment. Explicit-version trigger branches (`branch#vX.Y.Z[-rc.N]`) are now validated by `gitsemver validate --type any` and rejected on invalid input — strings that previously slipped through the loose regex (e.g. `1.2.3.foo`) are now hard failures with a clear error. The job now checks out the base branch with `fetch-depth: 0` and `persist-credentials: false` so gitsemver can see full tag history.
- `create-release.yaml` validates the version parsed from the release-PR commit title with `gitsemver` rather than an inline regex. RC tags (`vX.Y.Z-rc.N`) are first-class: they create the tag and GH release like a stable version, and they DO still trigger the post-release `-dev` bump of `project.go` (the new dev string targets the stable the RC is leading toward, e.g. `1.3.0-rc.1` ➝ `1.3.0-dev`). The long-lived `release-vX.Y.x` branch is only cut for stable major/minor releases — RC releases skip that job.
- `release.yaml` (release-please) auto-merge reconciler now strips any pre-release suffix from the manifest versions before the numeric `X.Y.Z` compare, so a `1.3.0-rc.1 → 1.3.0-rc.2` PR (or an RC ➝ stable promotion) is classified as `bump=patch` rather than silently `bump=none`. Auto-merge therefore honours the configured `auto-merge-level` ceiling on RC PRs too. Consumers wanting RC support on this path enable it in their own `release-please-config.json` with `"versioning": "prerelease"`, `"prerelease": true`, `"prerelease-type": "rc"` — `release.yaml` itself stays single-code-path.

### Removed

- `create-release.yaml` no longer recognises the legacy "reference version" form `vX.Y.Z-N` (e.g. `v1.2.3-4`) — the dedicated `ref_version` job and its special-case regex are gone. Any repo still pushing such tags via this workflow will need to migrate to the RC form (`vX.Y.Z-rc.N`).
- `create-release.yaml` and `create-release-pr.yaml` no longer install `fsaintjacques/semver-tool`; all next-version arithmetic now goes through `gitsemver` (or bash parameter expansion on a version string already validated by it).

## 2026-06-18

### Fixed

- Download `architect` binary instead of tarball when installing it.

## 2026-06-08

### Fixed

- `update-chart` now uses the bare chart name instead of `helm/{{chart-name}}` since a new [devctl update](https://github.com/giantswarm/devctl/pull/1837) broke the current workflow.
- Update GO_VERSION on documentation-validation workflow.

## 2026-05-27

### Added

- `release.yaml` (release-please reusable workflow) gained an `auto-merge-level` input (`none`, `patch`, `minor`, `major`; default `none`). When set, the workflow enables GitHub auto-merge (`gh pr merge --auto --squash`) on the open release-please PR if the PR's bump is no larger than the configured ceiling, so the PR merges automatically once CI passes. The bump is derived from `.release-please-manifest.json` (next version on the PR head branch vs. current version on the base branch), so it is independent of each caller's PR-title configuration. Auto-merge is reconciled on every run — if a release-please PR's bump grows past the ceiling (e.g. from `patch` to `major`) before it is merged, auto-merge is disabled again. The default `none` preserves the previous behaviour (no auto-merge). The merge is performed with the `release-please` GitHub App token, so the merge is attributed to the App; the App must be granted bypass on any branch protection and the repository must have "Allow auto-merge" enabled.

### Changed

- `release.yaml` (release-please reusable workflow) now authenticates via a GitHub App instead of a PAT. Callers must pass `RELEASE_PLEASE_CLIENT_ID` and `RELEASE_PLEASE_PRIVATE_KEY` secrets in place of `TAYLORBOT_GITHUB_ACTION`. Using an App token (minted by `actions/create-github-app-token`) means release PRs trigger downstream workflows — unlike commits made with `GITHUB_TOKEN` or PRs opened by a PAT in some configurations — and removes the dependency on the taylorbot user account.
- `create-release-pr` now opens release PRs with a Conventional Commits-compatible title of the form `chore(release): vX.Y.Z` (previously `Release vX.Y.Z`). The release commit message it creates uses the same form.
- `create-release` and `update-action-version` accept both the new `chore(release): vX.Y.Z` form and the legacy `Release vX.Y.Z` form, so in-flight release PRs created by older versions of `create-release-pr` continue to be picked up after their merge commit lands.
- `validate-changelog.yaml` now validates the H3 sections of the version block against the [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) set: `### Added`, `### Changed`, `### Deprecated`, `### Removed`, `### Fixed`, `### Security`. Unknown H3 sections fail validation. `### Security` is accepted for CVE fixes and vulnerability mitigations. Release CHANGELOGs that do not use `### Security` continue to pass.
- `fix-vulnerabilities` now opens PRs with the Conventional Commits title `fix(nancy): remediate findings on <branch>` (previously `Remediate Nancy findings on <branch>`). The intermediate commit it creates uses `fix(nancy): remediate nancy findings`.
- `update-chart` now opens PRs with the Conventional Commits title `chore(chart): automated update from upstream` (previously `Automated update from upstream`). The intermediate commit it creates uses the same form.

## 2026-05-20

### Added

- Add reusable workflow `semantic-pull-request.yaml`. Validates that a pull request title follows Conventional Commits, using `amannn/action-semantic-pull-request`'s default type set (sourced from [`commitizen/conventional-commit-types`](https://github.com/commitizen/conventional-commit-types): `build`, `chore`, `ci`, `docs`, `feat`, `fix`, `perf`, `refactor`, `revert`, `style`, `test`). Callers trigger it on `pull_request` with `types: [opened, edited, synchronize]`.

## 2026-05-19

### Changed

- Replace `mindsers/changelog-reader-action` with an inline `awk` extractor in the `create-release` workflow. The upstream action is unmaintained and still runs on Node 20, which is being deprecated by GitHub Actions on 2026-06-02 (see [giantswarm/giantswarm#36091](https://github.com/giantswarm/giantswarm/issues/36091)). Inline shell has no Node runtime, so the workflow is no longer exposed to future Node-deprecation cycles. The replacement was validated byte-for-byte against 128 historical release bodies produced by the action across 100 consumer repos.

## 2026-05-12

### Added

- Add reusable workflow `js-dependency-audit.yaml`. It runs an audit (`npm`, `pnpm`, `yarn npm audit`, or `yarn audit`) on every JS project in a PR's head and base, then posts a sticky PR comment summarizing vulnerabilities and highlighting which ones the PR adds or removes.

## 2026-05-11

### Fixed

- Renamed `HERALD_CLIENT_ID` to `HERALD_APP_ID` in fix-vulnerabilities workflow to avoid a missing secret scenario in devctl generated files.

## 2026-05-07

### Changed

- Change actions/create-github-app-token param `app-id` to `client-id`.

## 2026-04-24

- Fix interpretation of `fetch-deep-gitlog-for-build` input in `crteate-release` workflow, to allow for fetching git log.

## 2026-04-17

### Changed

- Bump `giantswarm/install-binary-action` from `v4.0.0` to `v4.0.1` in `create-release`, `create-release-pr`, and `helm-render-diff` workflows to pick up the fix for the `mkdir: File exists` collision in pre-commit runs (see `giantswarm/install-binary-action#334`).

## 2026-04-15

### Added

- Add a new `dispatch-update-chart-events` action to send `update-chart` events to a central repository.

## 2026-03-05

### Added

- Add tool configuration options for `zizmor` (GitHub Action security scanning).

## 2026-03-04

### Added

- Add `analyze-github-actions` action for scanning GitHub Actions.

## 2026-02-09

### Fixed

- Revert job reordering in `create-release-pr` and use `Release-Workflow-Run` trailer on all commits to prevent duplicate workflow runs.

## 2026-02-07

### Added

- Add reusable workflow `update-action-version.yaml` to update version in composite action.yml files during release PRs.

## 2026-02-06

### Changed

- Skip `ossf-scorecard` workflow in private repositories to avoid unnecessary failures.

## 2026-02-05

### Fixed

- Prevent duplicate workflow runs in `create-release-pr` by reordering jobs.

## 2026-02-04

### Added

- Add reusable workflow `create-release.yaml` with inputs for CLI build artifacts and optional full git history fetch.

### Fixed

- Prevent duplicate workflow runs in `create-release-pr` by marking commits with `Release-Workflow-Run` trailer.

## 2026-02-03

### Added

- Add reusable workflow `ensure-major-version-tags.yaml`.
- Add reusable workflow `documentation-validation.yaml`.
- Add reusable workflow `json-schema-validation.yaml`.
- Add reusable workflow `cluster-values-validation.yaml`.
- Add reusable workflow `helm-render-diff.yaml`.
- Add reusable workflow `update-chart.yaml`.

### Fixed

- Prevent duplicate `prepare_release_pr` job runs in `create-release-pr` workflow by adding `[skip ci]` to the commit message.

## 2026-02-02

### Fixed

- Set fall-back log level "info" for nancy-fixer workflow.

## 2026-01-30

### Fixed

- Replace `permissions: read-all` with explicit job-level permissions in `ossf-scorecard` and `publish-techdocs` workflows to work correctly when called from workflows with restricted permissions. Added full set of read permissions to `ossf-scorecard` job as recommended for private repositories (`contents`, `actions`, `issues`, `pull-requests`, `checks`).

## 2026-01-23

### Added

- Add pull request template with checklist for changelog.

### Changed

- Set restrictive default token permissions for `create-release-pr`, `fix-vulnerabilities`, `chart-values`, `gitleaks`, `go-coverage`, `issue-to-customer-board`, `validate-changelog`, `validate-file-names`, and `validate-workflows` workflows.

### Fixed

- Fix git push in "Create Release PR" workflow by disabling credential persistence in checkout steps.

## 2026-01-16

### Changed

- Allow setting log level for nancy-fixer workflow.

## 2025-12-16

### Changed

- Make `create-release-pr` aware of ABS setting `.replace-app-version-with-git` and update `Chart.yaml` accordingly.

## 2025-10-31

### Added

- Add workflow "Add issue to general customer board".

### Changed

- Improve output of "Validate workflows" workflow.

## 2025-10-28

### Added

- Add workflow to validate file names.

## 2025-10-16

### Added

- Add OSSI credentials to fix-vulnerabilities workflow.

### Fixed

- Fix wrong env variable name for fix-vulnerabilities.

## 2025-10-10

### Fixed

- Fix go-coverage workflow.

## 2025-08-18

### Changed

- Relax yamllint rule: min-spaces-from-comments.

## 2025-08-15

### Added

- Add yaml linting to validate-workflows.

## 2025-07-09

### Changed

- Set CODEOWNERS for specific files.
- Specify workflow permissions.

## 2025-06-26

### Added

- Add changelog validation workflow for release PRs.

## 2025-06-03

### Added

- Add workflow "Validate chart values and schema".
- Add OSSF Scorecard workflow.
- Add "Fix vulnerabilities" workflow.
- Create Renovate config.

### Changed

- Allow Renovate to update binaries in workflows.

### Removed

- Delete non-functioning "Create release" workflow.

## 2025-06-02

### Added

- Add go-coverage workflow.

## 2025-05-30

### Added

- Add Publish TechDocs workflow.
- Add workflow to validate workflows.

### Changed

- Rename first workflow files.

## 2025-05-28

### Changed

- Assign honeybadgers as CODEOWNERS.

## 2025-05-21

### Added

- Initial commit with reusable workflows: Create Release PR, Gitleaks.
