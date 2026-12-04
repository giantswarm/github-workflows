const { test } = require('node:test');
const assert = require('node:assert/strict');
const { safeChanges, checksGreen, eligibleMergeEvent, merge } = require('./mergeNancy.cjs');
const { publish } = require('./publishNancy.cjs');

const now = Date.parse('2026-12-02T12:00:00Z');
const sha = 'a'.repeat(40);
const baseSha = 'b'.repeat(40);
const repository = 'giantswarm/example';
const bot = 'heraldbot[bot]';
const status = { context: 'ci/circleci: go-build', state: 'success', creator: { login: 'circleci-app[bot]' },
  target_url: 'https://circleci.com/gh/giantswarm/example/42' };

test('only dependency files and newly added ignores with bounded valid expiry qualify', () => {
  const file = patch => [{ filename: '.nancy-ignore', status: 'modified', patch,
    additions: patch.split('\n').filter(line => line.startsWith('+')).length,
    deletions: patch.split('\n').filter(line => line.startsWith('-')).length }];
  for (const patch of ['+CVE-2026-1234 until=2026-12-31 # module since=2026-12-01',
    '-CVE-2026-1234\n+# removed obsolete ignore', '+CVE-2026-1234 until=2027-01-01']) {
    assert.equal(safeChanges(file(patch), 1, now), true, patch);
  }
  for (const patch of ['+CVE-2026-1234', '+CVE-2026-1234 until=2027-01-02',
    '+CVE-2026-1234 until=2026-12-02', '+CVE-2026-1234 until=2026-11-31', '+* until=2026-12-31',
    '+++CVE-2026-1234']) {
    assert.equal(safeChanges(file(patch), 1, now), false, patch);
  }
  assert.equal(safeChanges([{ filename: '.github/workflows/test.yaml', status: 'modified', patch: '+run: true' }], 1, now), false);
  assert.equal(safeChanges([{ filename: 'go.mod', status: 'modified' }], 1, now), false);
  assert.equal(safeChanges(file('+CVE-2026-1234 until=2026-12-31'), 2, now), false);
});

test('a truncated patch cannot hide an unbounded ignore or another dependency change', () => {
  for (const filename of ['.nancy-ignore', 'go.mod', 'go.sum']) {
    const file = { filename, status: 'modified', patch: '+# visible safe line', additions: 2, deletions: 0 };
    assert.equal(safeChanges([file], 1, now), false);
    assert.equal(safeChanges([{ ...file, additions: 1, deletions: 1 }], 1, now), false);
    assert.equal(safeChanges([{ ...file, additions: undefined }], 1, now), false);
  }
});

test('CI must be current, complete, and successful, with a CircleCI Go status', () => {
  assert.equal(checksGreen([], []), false);
  assert.equal(checksGreen([], [status]), true);
  assert.equal(checksGreen([], [{ ...status, state: 'pending' }, status]), false);
  assert.equal(checksGreen([], [status, { ...status, state: 'failure' }]), true);
  assert.equal(checksGreen([{ status: 'in_progress' }], [status]), false);
  assert.equal(checksGreen([{ status: 'completed', conclusion: 'failure' }], [status]), false);
  assert.equal(checksGreen([], [{ ...status, creator: { login: 'oauth-user' } }]), true);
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
    files: [{ filename: 'go.mod', status: 'modified', patch: '-old\n+new', additions: 1, deletions: 1 }],
    statuses: [status], checks: [], stale: false,
    build: { username: 'giantswarm', reponame: 'example', vcs_revision: sha, status: 'success',
      branch: 'remediate-vulnerabilities-main', workflows: { job_name: 'go-build' } },
  };
  let prReads = 0;
  return { data, writes, deps: {
    now: () => now, bot,
    circle: async path => {
      assert.equal(path, '/api/v1.1/project/github/giantswarm/example/42');
      return data.build;
    },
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

const completion = (branch = 'remediate-vulnerabilities-main', path = '.github/workflows/zz_generated.pre-commit.yaml') => ({
  name: 'workflow_run', event: { action: 'completed', workflow_run: {
    head_branch: branch, path, head_repository: { full_name: repository },
  } },
});

test('only same-repository remediation CI or the base fixer completion wakes merging', () => {
  for (const trigger of [completion(), completion('main', '.github/workflows/zz_generated.fix_vulnerabilities.yaml')]) {
    assert.equal(eligibleMergeEvent(trigger.name, trigger.event, repository, 'main'), true);
  }
  const fork = completion(); fork.event.workflow_run.head_repository.full_name = 'outsider/example';
  const unfinished = completion(); unfinished.event.action = 'in_progress';
  for (const trigger of [fork, unfinished, completion('main'), completion('feature'),
    completion('remediate-vulnerabilities-old-base'),
    completion('remediate-vulnerabilities-main', '.github/workflows/zz_generated.nancy_remediation.yaml'),
    { name: 'schedule', event: {} }]) {
    assert.equal(eligibleMergeEvent(trigger.name, trigger.event, repository, 'main'), false);
  }
});

for (const scenario of ['CircleCI last', 'Actions last', 'fixer last', 'failed Actions rerun']) {
  test(`completion order: ${scenario} waits then validates the current commit`, async () => {
    const f = fixture();
    f.deps.trigger = completion();
    if (scenario === 'CircleCI last') f.data.statuses = [{ ...status, state: 'pending' }];
    if (scenario === 'Actions last') f.data.checks = [{ status: 'in_progress', conclusion: null }];
    if (scenario === 'fixer last') f.data.run.conclusion = null;
    if (scenario === 'failed Actions rerun') f.data.checks = [{ status: 'completed', conclusion: 'failure' }];
    await merge(repository, f.deps);
    assert.equal(f.writes.length, 0, 'a completed workflow is not proof of overall readiness');
    f.data.statuses = [status];
    f.data.checks = [{ status: 'completed', conclusion: 'success' }];
    f.data.run.conclusion = 'success';
    if (scenario === 'CircleCI last') f.deps.trigger = { name: 'status', event: { state: 'success' } };
    if (scenario === 'fixer last') f.deps.trigger = completion('main', '.github/workflows/zz_generated.fix_vulnerabilities.yaml');
    assert.match(await merge(repository, f.deps), /Merged remediation PR/);
    assert.equal(f.writes.length, 1);
    assert.equal(f.writes[0].body.sha, sha);
  });
}

test('an unrelated completion does not inspect or merge a ready remediation PR', async () => {
  const f = fixture(); f.deps.trigger = completion('main');
  assert.match(await merge(repository, f.deps), /No relevant/);
  assert.equal(f.writes.length, 0);
});

test('a late successful event for an old commit cannot approve a pending current head', async () => {
  const f = fixture(); f.deps.trigger = completion();
  f.deps.trigger.event.workflow_run.head_sha = baseSha;
  f.deps.trigger.event.workflow_run.conclusion = 'success';
  f.data.checks = [{ status: 'in_progress', conclusion: null }];
  assert.match(await merge(repository, f.deps), /Waiting for successful CI/);
  assert.equal(f.writes.length, 0);
});

test('merges only the validated SHA using the App identity', async () => {
  const f = fixture();
  assert.match(await merge(repository, f.deps), /Merged remediation PR/);
  assert.deepEqual(f.writes, [{ path: `/repos/${repository}/pulls/7/merge`, method: 'PUT', body: { merge_method: 'squash', sha } }]);
});

test('App repository dispatch establishes trusted fixer provenance', async () => {
  const f = fixture(); f.data.run.event = 'repository_dispatch';
  f.deps.trigger = completion('main', '.github/workflows/zz_generated.fix_vulnerabilities.yaml');
  assert.match(await merge(repository, f.deps), /Merged remediation PR/);
  assert.equal(f.writes.length, 1);
});

test('OAuth status authors qualify when CircleCI confirms the successful job', async () => {
  const f = fixture(); f.data.statuses = [{ ...status, creator: { login: 'oauth-user' } }];
  assert.match(await merge(repository, f.deps), /Merged remediation PR/);
  assert.equal(f.writes.length, 1);
});

for (const [field, value] of [['vcs_revision', baseSha], ['status', 'failed'], ['reponame', 'other'],
  ['workflows', { job_name: 'build-chart' }]]) {
  test(`a forged successful status with mismatched CircleCI ${field} cannot merge`, async () => {
    const f = fixture(); f.data.build[field] = value;
    await assert.rejects(merge(repository, f.deps), /does not match/);
    assert.equal(f.writes.length, 0);
  });
}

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
  ['wrong CircleCI branch', d => { d.build.branch = 'other'; }],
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

for (const guarded of [false, true]) test(`an open remediation PR prevents publication from replacing a checked commit (guarded=${guarded})`, async () => {
  const calls = [];
  await publish(repository, 'main', baseSha, '42', { additions: [{}], deletions: [] }, async (path, options) => {
    calls.push({ path, options }); return [{ number: 7 }];
  }, guarded);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options, undefined);
});

for (const available of [true, false]) test(`the default publisher preserves native auto-merge (available=${available})`, async () => {
  const calls = [];
  const github = async (path, options) => {
    calls.push({ path, ...options });
    if (!options) return [];
    if (path.endsWith('/pulls')) return { number: 7, node_id: 'PR_7' };
    if (path === '/graphql' && options.body.query.includes('createCommitOnBranch')) {
      return { data: { createCommitOnBranch: { commit: { oid: sha } } } };
    }
    if (path === '/graphql') return available
      ? { data: { enablePullRequestAutoMerge: { pullRequest: { number: 7 } } } }
      : { errors: [{ message: 'Auto-merge is not enabled for this repository' }] };
    return {};
  };
  const result = await publish(repository, 'main', baseSha, '42',
    { additions: [{ path: 'go.mod', contents: 'bW9kdWxlIGV4YW1wbGU=' }], deletions: [] }, github);
  assert.match(result, available ? /enabled native auto-merge/ : /native auto-merge is unavailable/);
  const graphql = calls.filter(c => c.path === '/graphql');
  assert.equal(graphql.length, 2);
  assert.equal(graphql[0].body.variables.input.expectedHeadOid, baseSha);
  assert.match(graphql[1].body.query, /enablePullRequestAutoMerge/);
  assert.deepEqual(graphql[1].body.variables, { id: 'PR_7' });
  assert.equal(calls.filter(c => c.path.endsWith('/pulls')).length, 1);
  assert.equal(calls.some(c => c.path.endsWith('/merge') || c.path.endsWith('/reviews')), false);
});
