# Event-driven Nancy remediation

The generated `zz_generated.nancy_remediation.yaml` caller is opt-in through
`gen.nancyRemediation: true` in `giantswarm/github`. It uses the same positive
`Vulnerable Dependencies\s*┃\s*[1-9]` pattern as Marge, directly from Nancy's
existing text output. No confirmation marker or architect-orb upgrade is required.
A failed Go build alone is insufficient.

## Detection and dispatch

The controller accepts CircleCI's failed `ci/circleci: go-*` statuses, resolves
modern UUID or legacy job URLs, verifies the repository and commit SHA, and reads
only the failed Nancy step. Truncated logs, errors without a positive summary,
zero findings, forks, stale PR heads, and remediation branches do not trigger a
fix. A positive summary can come from a partial dependency enumeration; it is a
trigger to rescan the default branch, not proof that the original scan was complete.
Public CircleCI projects need no token; private projects can pass
the optional `CIRCLECI_TOKEN` secret. Signed log URLs receive no credentials.
Both GitHub App and OAuth integrations work: OAuth statuses can be posted as a
human user. The controller verifies the repository, SHA, job name, and result
against CircleCI's API instead of relying on the GitHub status author's login.

Only the default branch and current same-repository PRs targeting it qualify.
The opted-in fixer listens for the named `nancy-remediation`
`repository_dispatch` event, which GitHub runs on the default branch. The event
contains no caller-selected ref or branch. It rescans the base; findings confined to a feature branch need a
separate PR fix and produce no base-branch remediation PR. Maintenance branches
remain available through the existing manual fixer dispatch.

An open remediation PR, an active fixer, or a run started within 30 minutes
prevents another dispatch. Controller events queue serially (up to GitHub's 100
pending-run limit), and fixer jobs serialize per base branch. The fixer leaves
an existing remediation PR unchanged. The weekly/manual discovery paths remain.

## Guarded merging

Opted-in fixer callers set `guarded_merge: true`, disabling native auto-merge.
The controller runs after successful CircleCI statuses, external check runs,
and `workflow_run: completed` events. There is no controller cron or long-running
wait. GitHub Actions' own `check_run` events do not trigger another workflow, so
Actions completion uses `workflow_run` instead. The weekly fixer schedule remains.

After each workflow generation pass, devctl derives the watched workflow names
from the repository's workflow files, including separately generated pre-commit
and custom workflows. It excludes the controller and reusable-only workflows,
and refreshes names after renames or removals. Run generation after adding or
renaming custom CI. Completion events are filtered to the same repository's
current remediation branch or its default-branch fixer. The latter handles CI
finishing before the fixer records successful provenance. Dispatch uses a
short-lived Herald App token scoped to Contents write (already granted for
publication); dispatching with
`GITHUB_TOKEN` suppresses the downstream fixer completion event. The normal
workflow token is read-only. An event only wakes
the guard; it never substitutes for querying the PR's current head and checks.

If an API failure or a GitHub refusal leaves an otherwise-ready PR open with no
further CI events, rerun the failed controller or dispatch it manually. There is
no periodic recovery loop. All merge validation runs again on each attempt.

Before merging it requires:

- An open, non-draft PR authored by the configured App, from the same repository's
  `remediate-vulnerabilities-<default branch>` branch.
- Exactly one verified commit authored by that App and committed by GitHub's
  `web-flow` identity. The fixer uses `createCommitOnBranch` to sign it; the API
  fixes authorship to the authenticated identity. Its `Nancy-Fixer-Run`
  trailer must identify a successful scheduled, manually dispatched, or repository-dispatched run of the generated
  fixer on the default branch; the commit's parent must be that run's head SHA.
- Changes only to root `go.mod`, `go.sum`, or `.nancy-ignore`, with a complete
  diff. Every added ignore must name an advisory and expire after today and within
  30 days. Existing unchanged ignores are not rewritten by the guard.
- A successful CircleCI Go status backed by a matching successful CircleCI job
  on the remediation branch, all reported statuses successful, and all
  reported check runs complete without failure. Missing required checks and
  their expected source Apps are enforced by GitHub at merge time.

The merge uses Herald's installation token and the validated head SHA. A changed
head, new base, failed/pending check, missing permission, or additional review rule
leaves the PR open. No workflow edits protections or submits approving reviews.
All controller and publishing code comes from `giantswarm/github-workflows@main`;
no privileged job checks out a PR head.

The reconciler must give Herald (numeric App id `414149`) **pull-request bypass
of `devctl: review` only**. Never add it to the required-check ruleset.
`agentMerge: false` overrides the opt-in. GitHub grants bypass to an App across
the ruleset, not to an individual PR type; the guard is the restriction on which
Nancy PRs this workflow merges. Additional organization rulesets still apply.

## Rollout and rollback

Implementation dependencies: giantswarm/github-workflows#398,
giantswarm/devctl#3822, and giantswarm/github#7447.

1. Merge the shared workflows. Existing Nancy output provides the detection
   signal, so no orb release or consumer orb upgrade is needed.
2. Release devctl with `--nancy-remediation` and `--nancy-app-id`, update the
   `giantswarm/github` devctl pin, schema, generator and reconciler wiring.
3. Use `devctl repo update klaus-gateway --set gen.nancyRemediation=true --dry-run`
   to review the pilot declaration, then submit it through Repo Manager. Its
   current deployed schema cannot accept this field until step 2 lands.
4. Merge the generated pilot callers. Close or manually
   review older remediation PRs with native auto-merge armed **before** granting
   Herald the review bypass. Reconciliation may run before align-files, so do not
   land the opt-in while an old auto-merge PR is pending.
5. Observe a real Nancy failure through status evidence, exactly one fixer run,
   one signed PR, green CI, and a merge without approval. Also exercise a scanner
   outage, a duplicate event, a pending/failed check, and an out-of-scope diff.
   Do not inject a vulnerable dependency into the production default branch just
   to demonstrate the trigger; use an existing finding or a disposable test repo.
6. Enable more repositories only after that pilot succeeds. Removing the opt-in
   removes the controller and review bypass on regeneration/reconciliation.
   The weekly fixer continues opening PRs through its existing review policy.

## Recovering a conflicted remediation PR

The fixer preserves an existing remediation PR, including one that conflicts
with the base. It does not rebase or replace that PR automatically. Inspect the
competing changes and record the old PR and signed commit, then close the stale
PR and manually run `zz_generated.fix_vulnerabilities.yaml` on the current
default branch, with its `branch` input set to that same branch. The fixer
rescans the current base and publishes a fresh signed commit when fixes remain.
If the competing change already resolved the findings, it reports no changes
and opens no replacement PR.

Resolve the conflict through this fresh fixer run rather than pushing a human
resolution onto the bot branch: guarded merging requires the single signed
commit and its successful fixer-run provenance. Keep any unrelated work from
the old PR separately before closing it. The scheduled fixer can also perform
the rescan after the stale PR is closed.

Local validation:

```sh
node --test .github/scripts/nancyRemediation.test.cjs .github/scripts/mergeNancy.test.cjs
actionlint .github/workflows/nancy-remediation.yaml .github/workflows/fix-vulnerabilities.yaml
```

GitHub documents [signed API commits](https://github.blog/changelog/2021-09-13-a-simpler-api-for-authoring-commits/),
[queued concurrency](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency),
and [workflow events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows).
