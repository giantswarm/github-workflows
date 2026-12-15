const fs = require('node:fs');
const { allPages, clients, verifiedGoBuild } = require('./nancyRemediation.cjs');

const allowedFiles = new Set(['go.mod', 'go.sum', '.nancy-ignore']);
const dayMs = 24 * 60 * 60 * 1000;

function safeChanges(files, expectedCount, now = Date.now()) {
  if (!files.length || files.length !== expectedCount) return false;
  for (const file of files) {
    if (!allowedFiles.has(file.filename) || !['added', 'modified', 'removed'].includes(file.status)
        || typeof file.patch !== 'string') return false;
    // GitHub can truncate a patch while still returning a string. Every changed
    // line must be present before the patch can establish a bounded ignore.
    const lines = file.patch.split('\n');
    if (!Number.isSafeInteger(file.additions) || !Number.isSafeInteger(file.deletions)
        || file.additions !== lines.filter(line => line.startsWith('+')).length
        || file.deletions !== lines.filter(line => line.startsWith('-')).length) return false;
    if (file.filename !== '.nancy-ignore') continue;
    for (const line of lines) {
      if (!line.startsWith('+')) continue;
      const added = line.slice(1).trim();
      if (!added || added.startsWith('#')) continue;
      const entry = added.match(/^(?:CVE-\d{4}-\d+|GHSA-[\w-]+|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\s+until=(\d{4}-\d{2}-\d{2})(?:\s+#.*)?$/);
      if (!entry) return false;
      const expiry = Date.parse(`${entry[1]}T00:00:00Z`);
      const today = Math.floor(now / dayMs) * dayMs;
      if (!Number.isFinite(expiry) || new Date(expiry).toISOString().slice(0, 10) !== entry[1]
          || expiry <= today || expiry > today + 30 * dayMs) return false;
    }
  }
  return true;
}

// Every reported context must be complete and successful, and at least one Go
// CircleCI status must be present. GitHub enforces missing required contexts and
// their source Apps at merge time; Herald only bypasses the separate review rule.
function checksGreen(checks, statuses) {
  if (!statuses.some(s => /^ci\/circleci: go-/.test(s.context))) return false;
  const latest = new Map();
  for (const status of statuses) {
    if (!latest.has(status.context)) latest.set(status.context, status);
  }
  return [...latest.values()].every(s => s.state === 'success')
    && checks.every(c => c.status === 'completed' && ['success', 'neutral', 'skipped'].includes(c.conclusion));
}

function eligibleMergeEvent(name, event, repository, base) {
  if (name === 'workflow_dispatch') return true;
  if (name === 'status') return event.state === 'success';
  if (name === 'check_run') return event.action === 'completed';
  if (name !== 'workflow_run' || event.action !== 'completed') return false;
  const run = event.workflow_run;
  if (run?.head_repository?.full_name !== repository
      || run.path === '.github/workflows/zz_generated.nancy_remediation.yaml') return false;
  return run.head_branch === `remediate-vulnerabilities-${base}`
    || (run.head_branch === base && run.path === '.github/workflows/zz_generated.fix_vulnerabilities.yaml');
}

async function merge(repository, { github, circle, mergeGithub, bot, now = Date.now, trigger }) {
  const root = `/repos/${repository}`;
  const repo = await github(root);
  const base = repo.default_branch;
  if (trigger && !eligibleMergeEvent(trigger.name, trigger.event, repository, base)) {
    return 'No relevant remediation completion event';
  }
  const head = `remediate-vulnerabilities-${base}`;
  const candidates = await allPages(github, `${root}/pulls?state=open&base=${encodeURIComponent(base)}&head=${encodeURIComponent(`${repo.owner.login}:${head}`)}`);
  if (!candidates.length) return 'No open remediation PR';
  if (candidates.length !== 1) return 'Ambiguous remediation PRs; manual review required';
  const pr = await github(`${root}/pulls/${candidates[0].number}`);
  const sha = pr.head.sha;
  if (pr.state !== 'open' || pr.draft || pr.user?.login !== bot || pr.user?.type !== 'Bot'
      || pr.head.repo?.full_name !== repository || pr.base.repo?.full_name !== repository
      || pr.base.ref !== base || pr.head.ref !== head || !/^[0-9a-f]{40}$/.test(sha)) {
    return 'PR is not an eligible remediation PR';
  }
  const commits = await allPages(github, `${root}/pulls/${pr.number}/commits`);
  // createCommitOnBranch fixes the author to the credential owner and uses
  // GitHub's web-flow committer/signature, not the App as committer.
  if (commits.length !== 1 || commits[0].sha !== sha || commits[0].author?.login !== bot
      || commits[0].committer?.login !== 'web-flow' || commits[0].commit.verification?.verified !== true) {
    return 'PR must contain one GitHub-verified commit authored by the remediation App';
  }
  const provenance = commits[0].commit.message.match(/^Nancy-Fixer-Run: ([1-9]\d*)$/m);
  if (!provenance) return 'Commit has no fixer run provenance';
  const run = await github(`${root}/actions/runs/${provenance[1]}`);
  if (run.path !== '.github/workflows/zz_generated.fix_vulnerabilities.yaml' || run.head_branch !== base
      || !['schedule', 'workflow_dispatch', 'repository_dispatch'].includes(run.event) || run.conclusion !== 'success'
      || commits[0].parents?.length !== 1 || commits[0].parents[0].sha !== run.head_sha) {
    return 'Commit does not come from a successful trusted base-branch fixer run';
  }
  const files = await allPages(github, `${root}/pulls/${pr.number}/files`);
  if (!safeChanges(files, pr.changed_files, now())) return 'Unexpected files, incomplete diff, or unbounded ignores; manual review required';
  const checks = await allPages(github, `${root}/commits/${sha}/check-runs?filter=latest`, 'check_runs');
  const statuses = await allPages(github, `${root}/commits/${sha}/statuses`);
  if (!checksGreen(checks, statuses)) return 'Waiting for successful CI on the current remediation commit';
  // CircleCI OAuth statuses use a human identity. Verify the actual job on the
  // candidate SHA instead of treating a particular status author as proof.
  const goStatus = statuses.find(s => /^ci\/circleci: go-/.test(s.context));
  const build = await verifiedGoBuild({ ...goStatus, sha }, repository, { circle });
  if (build.branch !== head) return 'CircleCI did not build the remediation branch';
  const current = await github(`${root}/pulls/${pr.number}`);
  if (current.head.sha !== sha || current.base.sha !== pr.base.sha || current.state !== 'open'
      || current.base.ref !== base || current.draft) return 'PR changed during validation; waiting for the next event';
  try {
    const result = await mergeGithub(`${root}/pulls/${pr.number}/merge`, {
      method: 'PUT', body: { merge_method: 'squash', sha },
    });
    if (!result.merged) throw new Error('GitHub did not merge the validated commit');
    return `Merged remediation PR #${pr.number} at ${sha}`;
  } catch (error) {
    if ([405, 409].includes(error.status)) return 'GitHub still requires checks, reviews, or an updated head; no rule was changed';
    throw error;
  }
}

async function main() {
  const repository = process.env.GITHUB_REPOSITORY;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository || '')) throw new Error('Invalid repository');
  const result = await merge(repository, {
    ...clients({ githubToken: process.env.GH_TOKEN, circleToken: process.env.CIRCLECI_TOKEN }),
    mergeGithub: clients({ githubToken: process.env.MERGE_TOKEN }).github,
    bot: process.env.REMEDIATION_BOT,
    trigger: { name: process.env.GITHUB_EVENT_NAME,
      event: JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')) },
  });
  console.log(result);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${result}\n`);
}

module.exports = { safeChanges, checksGreen, eligibleMergeEvent, merge };
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
