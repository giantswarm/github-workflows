const { test } = require('node:test');
const assert = require('node:assert/strict');
const { confirmedFindings, circleJob, dispatch, clients } = require('./nancyRemediation.cjs');

const repository = 'giantswarm/example';
const sha = 'a'.repeat(40);
const workflow = '11111111-1111-1111-1111-111111111111';
const job = '22222222-2222-2222-2222-222222222222';
const event = { state: 'failure', context: 'ci/circleci: go-build', sha,
  sender: { login: 'circleci-app[bot]' }, target_url: `https://app.circleci.com/workflow/${workflow}/job/${job}` };
const finding = '┃ Vulnerable Dependencies ┃ 1 ┃\n';

function fixture() {
  const writes = [];
  const data = {
    log: finding, branch: 'feature', revision: sha, status: 'failed', jobName: 'go-build', open: [], runs: [],
    pull: { state: 'open', head: { sha, ref: 'feature', repo: { full_name: repository } }, base: { ref: 'main' } },
  };
  return { data, writes, deps: {
    now: () => Date.parse('2026-12-02T12:00:00Z'),
    github: async (path, options) => {
      if (options?.method) { writes.push({ path, ...options }); return null; }
      if (path === `/repos/${repository}`) return { default_branch: 'main', owner: { login: 'giantswarm' } };
      if (path.includes('/commits/')) return [data.pull];
      if (path.includes('/branches/')) return { commit: { sha } };
      if (path.includes('/pulls?')) return data.open;
      if (path.includes('/runs?')) return { workflow_runs: data.runs };
      throw new Error(`Unexpected GitHub request ${path}`);
    },
    circle: async path => {
      if (path.endsWith(`/workflow/${workflow}`)) return { project_slug: `gh/${repository}` };
      if (path.endsWith('/job')) return { items: [{ id: job, job_number: 42 }] };
      if (path.endsWith('/42')) return { username: 'giantswarm', reponame: 'example', vcs_revision: data.revision,
        status: data.status, branch: data.branch, workflows: { job_name: data.jobName }, steps: [{ name: 'Check if dependencies have known security vulnerabilities',
          actions: [{ status: 'failed', output_url: 'https://output.circle-artifacts.com/output/job/42' }] }] };
      throw new Error(`Unexpected CircleCI request ${path}`);
    },
    output: async () => [{ message: data.log }],
  } };
}

test('Marge\'s positive summary detects findings without an orb marker', () => {
  for (const log of ['', 'CVE-2026-1234', 'Error: guide API request failed',
    finding.replace('┃ 1 ┃', '┃ 0 ┃'), 'NANCY_FINDINGS_CONFIRMED']) {
    assert.equal(confirmedFindings(log), false, log);
  }
  assert.equal(confirmedFindings(finding), true);
  assert.equal(confirmedFindings(finding.replace('┃ 1 ┃', '┃ 12 ┃')), true);
  assert.equal(confirmedFindings('\x1b[31m┃ Vulnerable Dependencies\x1b[0m ┃ \x1b[31m1\x1b[0m ┃\r\n'), true);
  assert.equal(confirmedFindings(`${finding}NANCY_FINDINGS_CONFIRMED\n`), true);
});

test('supports current UUID and legacy repository-scoped job URLs', () => {
  assert.deepEqual(circleJob(event.target_url, repository), { workflow, id: job });
  assert.deepEqual(circleJob('https://circleci.com/gh/giantswarm/example/42', repository), { number: 42 });
  assert.throws(() => circleJob('https://evil.example/gh/giantswarm/example/42', repository));
  assert.throws(() => circleJob('https://circleci.com/gh/other/repo/42', repository));
});

test('a marker-free PR failure dispatches the existing fixer on the trusted base', async () => {
  const f = fixture();
  await dispatch(event, repository, f.deps);
  assert.deepEqual(f.writes, [{ path: `/repos/${repository}/actions/workflows/zz_generated.fix_vulnerabilities.yaml/dispatches`,
    method: 'POST', body: { ref: 'main', inputs: { branch: 'main' } } }]);
});

test('dispatch uses the App client so the fixer can emit its completion event', async () => {
  const f = fixture();
  const appWrites = [];
  f.deps.dispatchGithub = async (path, options) => { appWrites.push({ path, ...options }); };
  await dispatch(event, repository, f.deps);
  assert.equal(f.writes.length, 0, 'the read client must never dispatch with GITHUB_TOKEN');
  assert.deepEqual(appWrites, [{ path: `/repos/${repository}/actions/workflows/zz_generated.fix_vulnerabilities.yaml/dispatches`,
    method: 'POST', body: { ref: 'main', inputs: { branch: 'main' } } }]);
  f.deps.dispatchGithub = async () => { throw new Error('App dispatch refused'); };
  await assert.rejects(dispatch(event, repository, f.deps), /App dispatch refused/);
  assert.equal(f.writes.length, 0, 'there is no fallback to the workflow token');
});

for (const [name, change] of [
  ['scanner error', f => { f.data.log = 'Error: guide API request failed'; }],
  ['zero findings', f => { f.data.log = finding.replace('┃ 1 ┃', '┃ 0 ┃'); }],
  ['fork', f => { f.data.pull.head.repo.full_name = 'outsider/example'; }],
  ['old PR commit', f => { f.data.pull.head.sha = 'b'.repeat(40); }],
  ['remediation branch', f => { f.data.branch = 'remediate-vulnerabilities-main'; }],
  ['existing PR', f => { f.data.open = [{ number: 7 }]; }],
  ['active fixer', f => { f.data.runs = [{ status: 'queued' }]; }],
  ['recent fixer', f => { f.data.runs = [{ status: 'completed', created_at: '2026-12-02T11:50:00Z' }]; }],
]) test(`${name} does not dispatch`, async () => {
  const f = fixture(); change(f);
  await dispatch(event, repository, f.deps);
  assert.equal(f.writes.length, 0);
});

test('mismatched CircleCI evidence fails without dispatching', async () => {
  const f = fixture(); f.data.revision = 'b'.repeat(40);
  await assert.rejects(dispatch(event, repository, f.deps), /does not match/);
  assert.equal(f.writes.length, 0);
});

test('OAuth statuses posted as a user dispatch only after CircleCI confirms findings', async () => {
  const f = fixture();
  await dispatch({ ...event, sender: { login: 'oauth-user' } }, repository, f.deps);
  assert.equal(f.writes.length, 1);
});

test('a status naming a different job cannot reuse CircleCI evidence', async () => {
  const f = fixture(); f.data.jobName = 'build-chart';
  await assert.rejects(dispatch(event, repository, f.deps), /does not match/);
  assert.equal(f.writes.length, 0);
});

test('successful statuses and unrelated job failures are ignored before API calls', async () => {
  const deps = { github: () => { throw new Error('must not read'); } };
  await dispatch({ ...event, state: 'success' }, repository, deps);
  await dispatch({ ...event, context: 'ci/circleci: build-chart' }, repository, deps);
});

test('signed log requests receive no GitHub or CircleCI credentials', async () => {
  const calls = [];
  const api = clients({ githubToken: 'github-test', circleToken: 'circle-test',
    fetchImpl: async (url, options) => { calls.push({ url, options }); return { ok: true, text: async () => '[]' }; } });
  await api.output('https://output.circle-artifacts.com/output/job/42');
  assert.deepEqual(calls[0].options.headers, {});
  assert.equal(calls[0].options.redirect, 'error');
  assert.throws(() => api.output('https://evil.example/log'), /Unexpected/);
});

test('current CircleCI presigned logs are allowed without credentials', async () => {
  const calls = [];
  const api = clients({ githubToken: 'github-test', circleToken: 'circle-test',
    fetchImpl: async (url, options) => { calls.push(options); return { ok: true, text: async () => '[]' }; } });
  await api.output('https://circleci.com/api/private/output/presigned/job/0/1?token=test-only');
  assert.deepEqual(calls[0].headers, {});
  assert.throws(() => api.output('https://circleci.com/api/other'), /Unexpected/);
});

test('an authenticated 404 can fall back to a public CircleCI project without the token', async () => {
  const calls = [];
  const api = clients({ githubToken: 'github-test', circleToken: 'circle-test',
    fetchImpl: async (url, options) => {
      calls.push(options);
      return calls.length === 1 ? { ok: false, status: 404 } : { ok: true, text: async () => '{}' };
    } });
  await api.circle('/api/v2/workflow/example');
  assert.equal(calls[0].headers['Circle-Token'], 'circle-test');
  assert.equal(calls[1].headers['Circle-Token'], undefined);
});

test('truncated output cannot establish findings', async () => {
  const f = fixture();
  f.deps.output = async () => [{ message: finding, truncated: true }];
  await assert.rejects(dispatch(event, repository, f.deps), /Invalid CircleCI step output/);
  assert.equal(f.writes.length, 0);
});
