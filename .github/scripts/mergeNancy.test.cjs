const { test } = require('node:test');
const assert = require('node:assert/strict');
const { safeChanges, checksGreen, merge } = require('./mergeNancy.cjs');
const { publish } = require('./publishNancy.cjs');

const now = Date.parse('2026-12-02T12:00:00Z');
const sha = 'a'.repeat(40);
const baseSha = 'b'.repeat(40);
const repository = 'giantswarm/example';
const bot = 'heraldbot[bot]';
const status = { context: 'ci/circleci: go-build', state: 'success', creator: { login: 'circleci-app[bot]' } };

test('only dependency files and newly added ignores with bounded valid expiry qualify', () => {
  const file = patch => [{ filename: '.nancy-ignore', status: 'modified', patch }];
  for (const patch of ['+CVE-2026-1234 until=2026-12-31 # module since=2026-12-01',
    '-CVE-2026-1234\n+# removed obsolete ignore', '+CVE-2026-1234 until=2027-01-01']) {
    assert.equal(safeChanges(file(patch), 1, now), true, patch);
  }
  for (const patch of ['+CVE-2026-1234', '+CVE-2026-1234 until=2027-01-02',
    '+CVE-2026-1234 until=2026-12-02', '+CVE-2026-1234 until=2026-11-31', '+* until=2026-12-31']) {
    assert.equal(safeChanges(file(patch), 1, now), false, patch);
  }
  assert.equal(safeChanges([{ filename: '.github/workflows/test.yaml', status: 'modified', patch: '+run: true' }], 1, now), false);
  assert.equal(safeChanges([{ filename: 'go.mod', status: 'modified' }], 1, now), false);
  assert.equal(safeChanges(file('+CVE-2026-1234 until=2026-12-31'), 2, now), false);
});

test('CI must be current, complete, and successful, with a genuine CircleCI Go status', () => {
  assert.equal(checksGreen([], []), false);
  assert.equal(checksGreen([], [status]), true);
  assert.equal(checksGreen([], [{ ...status, state: 'pending' }, status]), false);
  assert.equal(checksGreen([], [status, { ...status, state: 'failure' }]), true);
  assert.equal(checksGreen([{ status: 'in_progress' }], [status]), false);
  assert.equal(checksGreen([{ status: 'completed', conclusion: 'failure' }], [status]), false);
  assert.equal(checksGreen([], [{ ...status, creator: { login: 'someone' } }]), false);
});

function fixture() {
  const writes = [];
  const data = {
    pr: { number: 7, state: 'open', draft: false, user: { login: bot, type: 'Bot' }, changed_files: 1,
      head: { sha, ref: 'remediate-vulnerabilities-main', repo: { full_name: repository } },
      base: { sha: baseSha, ref: 'main', repo: { full_name: repository } } },
    commits: [{ sha, author: { login: bot }, committer: { login: 'web-flow' }, parents: [{ sha: baseSha }],
      commit: { verification: { verified: true }, message: 'fix(nancy): remediate nancy findings\n\nNancy-Fixer-Run: 42' } }],
    run: { path: '.github/workflows/zz_generated.fix_vulnerabilities.yaml', head_branch: 'main',
      head_sha: baseSha, event: 'workflow_dispatch', conclusion: 'success' },
    files: [{ filename: 'go.mod', status: 'modified', patch: '-old\n+new' }],
    statuses: [status], checks: [], stale: false,
  };
  let prReads = 0;
  return { data, writes, deps: {
    now: () => now, bot,
    github: async path => {
      if (path === `/repos/${repository}`) return { default_branch: 'main', owner: { login: 'giantswarm' } };
      if (path.includes('/pulls?')) return [{ number: 7 }];
      if (path.endsWith('/pulls/7')) {
        prReads++;
        return data.stale && prReads === 2 ? { ...data.pr, head: { ...data.pr.head, sha: 'c'.repeat(40) } } : data.pr;
      }
      if (path.includes('/pulls/7/commits?')) return data.commits;
      if (path.endsWith('/actions/runs/42')) return data.run;
      if (path.includes('/files?')) return data.files;
      if (path.includes('/check-runs?')) return { check_runs: data.checks };
      if (path.includes('/statuses?')) return data.statuses;
      throw new Error(`Unexpected request ${path}`);
    },
    mergeGithub: async (path, options) => { writes.push({ path, ...options }); return { merged: true }; },
  } };
}

test('merges only the validated SHA using the App identity', async () => {
  const f = fixture();
  assert.match(await merge(repository, f.deps), /Merged remediation PR/);
  assert.deepEqual(f.writes, [{ path: `/repos/${repository}/pulls/7/merge`, method: 'PUT', body: { merge_method: 'squash', sha } }]);
});

for (const [name, change] of [
  ['human author', d => { d.pr.user.login = 'someone'; }],
  ['fork', d => { d.pr.head.repo.full_name = 'outsider/example'; }],
  ['draft', d => { d.pr.draft = true; }],
  ['unsigned commit', d => { d.commits[0].commit.verification.verified = false; }],
  ['human commit', d => { d.commits[0].committer.login = 'someone'; }],
  ['spoofed bot committer', d => { d.commits[0].committer.login = bot; }],
  ['extra commit', d => { d.commits.push(d.commits[0]); }],
  ['failed fixer', d => { d.run.conclusion = 'failure'; }],
  ['untrusted fixer ref', d => { d.run.head_branch = 'feature'; }],
  ['wrong parent', d => { d.run.head_sha = sha; }],
  ['unexpected file', d => { d.files[0].filename = 'main.go'; }],
  ['failed CI', d => { d.statuses = [{ ...status, state: 'failure' }]; }],
  ['missing CI', d => { d.statuses = []; }],
  ['head changed', d => { d.stale = true; }],
]) test(`${name} leaves the PR for CI or manual review`, async () => {
  const f = fixture(); change(f.data);
  await merge(repository, f.deps);
  assert.equal(f.writes.length, 0);
});

test('GitHub still enforces a missing required check or an additional review rule', async () => {
  const f = fixture();
  f.deps.mergeGithub = async () => { const error = new Error('blocked'); error.status = 405; throw error; };
  assert.match(await merge(repository, f.deps), /GitHub still requires/);
});

test('publication binds one signed commit to its base and workflow run, without arming native auto-merge in guarded mode', async () => {
  const calls = [];
  const github = async (path, options) => {
    calls.push({ path, ...options });
    if (!options) return [];
    if (path === '/graphql') return { data: { createCommitOnBranch: { commit: { oid: sha } } } };
    if (path.endsWith('/pulls')) return { number: 7, node_id: 'PR_7' };
    return {};
  };
  await publish(repository, 'main', baseSha, '42', { additions: [{ path: 'go.mod', contents: 'bW9kdWxlIGV4YW1wbGU=' }], deletions: [] }, github, true);
  const graphql = calls.filter(c => c.path === '/graphql');
  assert.equal(graphql.length, 1);
  assert.equal(graphql[0].body.variables.input.expectedHeadOid, baseSha);
  assert.equal(graphql[0].body.variables.input.message.body, 'Nancy-Fixer-Run: 42');
});

test('an open remediation PR prevents publication from replacing a checked commit', async () => {
  const calls = [];
  await publish(repository, 'main', baseSha, '42', { additions: [{}], deletions: [] }, async (path, options) => {
    calls.push({ path, options }); return [{ number: 7 }];
  }, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options, undefined);
});
