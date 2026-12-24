const fs = require('node:fs');

const fixer = 'zz_generated.fix_vulnerabilities.yaml';
const cooldownMs = 30 * 60 * 1000;
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

function confirmedFindings(log) {
  const plain = log.replace(/\x1b\[[0-9;]*m/g, '');
  // Match Marge's cve-fix-on-base rule using existing Nancy output.
  // The fixer rescans the default branch before publishing any changes.
  return /Vulnerable Dependencies\s*┃\s*[1-9]/.test(plain);
}

function circleJob(url, repository) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port
      || !['circleci.com', 'app.circleci.com'].includes(parsed.hostname)) {
    throw new Error('Unrecognized CircleCI job URL');
  }
  const modern = parsed.pathname.match(new RegExp(`^/workflow/(${uuid})/job/(${uuid})$`));
  if (modern) return { workflow: modern[1], id: modern[2] };
  const parts = parsed.pathname.split('/').filter(Boolean);
  if (parts[0] === 'gh' && `${parts[1]}/${parts[2]}` === repository && /^\d+$/.test(parts[3]) && parts.length === 4) {
    return { number: Number(parts[3]) };
  }
  if (parts[0] === 'pipelines' && parts[1] === 'github' && `${parts[2]}/${parts[3]}` === repository
      && parts[5] === 'workflows' && parts[7] === 'jobs' && /^\d+$/.test(parts[8]) && parts.length === 9) {
    return { number: Number(parts[8]) };
  }
  throw new Error('CircleCI job URL does not identify this repository');
}

async function allPages(api, path, key) {
  const items = [];
  for (let page = 1; page <= 30; page++) {
    const data = await api(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    const batch = key ? data[key] : data;
    if (!Array.isArray(batch)) throw new Error('Unexpected paginated API response');
    items.push(...batch);
    if (batch.length < 100) return items;
  }
  throw new Error('API pagination limit reached; refusing an incomplete decision');
}

async function verifiedGoBuild(event, repository, { circle }) {
  if (!['success', 'failure'].includes(event.state) || !/^ci\/circleci: go-/.test(event.context || '')) {
    throw new Error('Not a completed CircleCI Go status');
  }
  const jobRef = circleJob(event.target_url, repository);
  let number = jobRef.number;
  if (!number) {
    const workflow = await circle(`/api/v2/workflow/${jobRef.workflow}`);
    if (workflow.project_slug !== `gh/${repository}` && workflow.project_slug !== `github/${repository}`) {
      throw new Error('CircleCI workflow belongs to another project');
    }
    let token = '';
    do {
      const page = await circle(`/api/v2/workflow/${jobRef.workflow}/job${token ? `?page-token=${encodeURIComponent(token)}` : ''}`);
      const job = page.items.find(item => item.id === jobRef.id);
      if (job) {
        number = job.job_number;
        break;
      }
      token = page.next_page_token;
    } while (token);
  }
  if (!Number.isSafeInteger(number) || number <= 0) throw new Error('CircleCI job number could not be resolved');
  const build = await circle(`/api/v1.1/project/github/${repository}/${number}`);
  const expectedStatus = event.state === 'success' ? 'success' : 'failed';
  if (`${build.username}/${build.reponame}` !== repository || build.vcs_revision !== event.sha
      || build.status !== expectedStatus || `ci/circleci: ${build.workflows?.job_name}` !== event.context) {
    throw new Error('CircleCI build does not match the commit status');
  }
  return build;
}

async function scanEvidence(event, repository, deps) {
  const build = await verifiedGoBuild(event, repository, deps);
  if (!build.branch || build.branch.startsWith('remediate-vulnerabilities-')) return null;
  for (const step of build.steps || []) {
    if (!['Check if dependencies have known security vulnerabilities',
      'architect/go-test: Check if dependencies have known security vulnerabilities'].includes(step.name)) continue;
    for (const action of step.actions || []) {
      if (action.status !== 'failed' || !action.output_url || action.truncated) continue;
      const messages = await deps.output(action.output_url);
      if (!Array.isArray(messages) || messages.some(item => typeof item.message !== 'string' || item.truncated)) {
        throw new Error('Invalid CircleCI step output');
      }
      if (confirmedFindings(messages.map(item => item.message).join(''))) return build.branch;
    }
  }
  return null;
}

async function dispatch(event, repository, deps) {
  const { github, dispatchGithub = github, now = Date.now } = deps;
  // OAuth integrations post statuses as a human user. The CircleCI API, not
  // the GitHub sender's login, establishes the build's identity and result.
  if (event.state !== 'failure' || !/^ci\/circleci: go-/.test(event.context || '')
      || !/^[0-9a-f]{40}$/.test(event.sha || '')) {
    return 'No eligible CircleCI failure';
  }
  const root = `/repos/${repository}`;
  const repo = await github(root);
  const base = repo.default_branch;
  if (!base || repo.archived) return 'Repository is archived or has no default branch';
  const branch = await scanEvidence(event, repository, deps);
  if (!branch) return 'No confirmed Nancy findings';
  if (branch !== base) {
    const pulls = await allPages(github, `${root}/commits/${event.sha}/pulls`);
    const pull = pulls.find(pr => pr.state === 'open' && pr.head.sha === event.sha
      && pr.head.ref === branch && pr.head.repo?.full_name === repository && pr.base.ref === base);
    if (!pull) return 'Failure is not on the default branch or an open same-repository PR targeting it';
  } else {
    const current = await github(`${root}/branches/${encodeURIComponent(base)}`);
    if (current.commit.sha !== event.sha) return 'Default branch has moved beyond the failing commit';
  }
  const open = await allPages(github, `${root}/pulls?state=open&base=${encodeURIComponent(base)}&head=${encodeURIComponent(`${repo.owner.login}:remediate-vulnerabilities-${base}`)}`);
  if (open.length) return 'A remediation PR is already open';
  const runsPath = `${root}/actions/workflows/${fixer}/runs?branch=${encodeURIComponent(base)}`;
  const since = encodeURIComponent(`>=${new Date(now() - cooldownMs).toISOString()}`);
  const runs = await allPages(github, `${runsPath}&created=${since}`, 'workflow_runs');
  // An old run waiting for a runner or environment still prevents another dispatch.
  for (const status of ['queued', 'in_progress', 'waiting', 'pending', 'requested']) {
    runs.push(...await allPages(github, `${runsPath}&status=${status}`, 'workflow_runs'));
  }
  if (runs.some(run => run.status !== 'completed' || now() - Date.parse(run.created_at) < cooldownMs)) {
    return 'The fixer is already running or ran within the last 30 minutes';
  }
  // repository_dispatch runs the opted-in caller on the default branch and
  // needs only the Contents write permission Herald already uses to publish.
  await dispatchGithub(`${root}/dispatches`, {
    method: 'POST', body: { event_type: 'nancy-remediation' },
  });
  return `Dispatched the fixer on ${base}; it rescans that branch and opens no PR for findings confined to the failing PR`;
}

function clients({ githubToken, circleToken, fetchImpl = fetch }) {
  async function json(url, headers = {}, options = {}) {
    const response = await fetchImpl(url, {
      method: options.method || 'GET', headers, redirect: 'error', signal: AbortSignal.timeout(30000),
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    });
    // Never print response bodies, signed output URLs, or authentication values.
    if (!response.ok) {
      const error = new Error(`${new URL(url).hostname} answered HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    const text = await response.text();
    if (text.length > 10 * 1024 * 1024) throw new Error('API response exceeds the 10 MiB limit');
    return text ? JSON.parse(text) : null;
  }
  return {
    github: (path, options = {}) => json(`https://api.github.com${path}`, {
      Accept: 'application/vnd.github+json', Authorization: `Bearer ${githubToken}`,
      'Content-Type': 'application/json', 'X-GitHub-Api-Version': '2022-11-28',
    }, options),
    circle: async path => {
      try {
        return await json(`https://circleci.com${path}`, {
          Accept: 'application/json', ...(circleToken ? { 'Circle-Token': circleToken } : {}),
        });
      } catch (error) {
        // CircleCI can hide public projects from a token without project access.
        if (!circleToken || error.status !== 404) throw error;
        return json(`https://circleci.com${path}`, { Accept: 'application/json' });
      }
    },
    output: url => {
      const parsed = new URL(url);
      const knownHost = parsed.hostname === 'output.circle-artifacts.com'
        || (parsed.hostname === 'circleci.com' && parsed.pathname.startsWith('/api/private/output/presigned/'));
      if (parsed.protocol !== 'https:' || !knownHost
          || parsed.username || parsed.password || parsed.port) {
        throw new Error('Unexpected CircleCI log host');
      }
      return json(url); // Signed log URLs never receive either service's credentials.
    },
  };
}

async function main() {
  const event = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const repository = process.env.GITHUB_REPOSITORY;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository || '')) throw new Error('Invalid repository');
  const deps = clients({ githubToken: process.env.GH_TOKEN, circleToken: process.env.CIRCLECI_TOKEN });
  // An App-dispatched fixer emits workflow_run on completion. Dispatching with
  // GITHUB_TOKEN suppresses that downstream event and strands a fixer-last PR.
  deps.dispatchGithub = clients({ githubToken: process.env.DISPATCH_TOKEN }).github;
  const result = await dispatch(event, repository, deps);
  console.log(result);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${result}\n`);
}

module.exports = { confirmedFindings, circleJob, allPages, verifiedGoBuild, scanEvidence, dispatch, clients };
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
