import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { setTimeout as pause } from 'node:timers/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const REPOSITORY = 'gernotfound/logbook';
const SHA = /^[a-f0-9]{40}$/;
const MAX_CHECKS = 181;
const CHECK_INTERVAL_MS = 15_000;

export const PRIVATE_DEPENDENCIES = Object.freeze([
  {
    workflow: 'cloudflare-api-isolated.yml',
    path: '.github/workflows/cloudflare-api-isolated.yml',
    job: 'Deploy and verify private Auth Gate + D1 API',
  },
  {
    workflow: 'cloudflare-kinde-private.yml',
    path: '.github/workflows/cloudflare-kinde-private.yml',
    job: 'Compile, deploy and attest Kinde HTTP Worker without public route',
  },
]);

function api(path) {
  return JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8' }));
}

function trusted(run, dependency, sha) {
  return run?.head_sha === sha && run.head_branch === 'main'
    && run.path === dependency.path && run.event === 'workflow_run'
    && run.repository?.full_name === REPOSITORY
    && run.head_repository?.full_name === REPOSITORY
    && Number.isSafeInteger(run.id) && run.id > 0
    && Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0
    && Number.isSafeInteger(run.run_number) && run.run_number > 0;
}

export function selectPrivateRun(runs, dependency, sha) {
  assert.ok(Array.isArray(runs), 'Missing GitHub private release run inventory');
  return runs.filter(run => trusted(run, dependency, sha))
    .sort((a, b) => b.run_number - a.run_number || b.run_attempt - a.run_attempt || b.id - a.id)[0] ?? null;
}

export function assessPrivateRun(run, jobs, dependency) {
  if (!run || run.status !== 'completed') return { state: 'pending', reason: 'run not completed' };
  if (run.conclusion !== 'success') {
    return { state: 'failed', reason: 'private workflow completed with ' + run.conclusion };
  }
  if (!Array.isArray(jobs)) return { state: 'pending', reason: 'job readback unavailable' };
  const relevant = jobs.filter(job => job?.name === dependency.job);
  if (relevant.length > 1) return { state: 'failed', reason: 'duplicate private release job' };
  if (relevant.length === 0) return { state: 'pending', reason: 'job not visible yet' };
  if (relevant[0].status !== 'completed') return { state: 'pending', reason: 'job not completed' };
  return relevant[0].conclusion === 'success'
    ? { state: 'ready' }
    : { state: 'failed', reason: 'private release job concluded ' + relevant[0].conclusion };
}

// The two Worker workflows share a provider-write queue, but frontend build
// runs in parallel. This barrier prevents a successful old Worker revision
// from being mistaken for the private release required by the same main SHA.
export async function awaitPrivateDependencies({
  sha,
  repository = REPOSITORY,
  request = api,
  sleep = pause,
  attempts = MAX_CHECKS,
  intervalMs = CHECK_INTERVAL_MS,
  log = console.log,
} = {}) {
  assert.equal(repository, REPOSITORY, 'Unexpected release repository');
  assert.match(sha ?? '', SHA, 'Missing exact main SHA');
  assert.ok(Number.isSafeInteger(attempts) && attempts >= 1 && attempts <= MAX_CHECKS);
  let previousPending = '';
  for (let attempt = 1; attempt <= attempts; attempt++) {
    // A superseded main must stop rather than hold a slot for a stale release.
    if (attempt === 1 || attempt % 4 === 0) {
      const current = request('repos/' + repository + '/git/ref/heads/main')?.object?.sha;
      assert.equal(current, sha, 'Main advanced during private release coordination');
    }
    const pending = [];
    for (const dependency of PRIVATE_DEPENDENCIES) {
      const base = 'repos/' + repository + '/actions/';
      const runs = request(base + 'workflows/' + dependency.workflow
        + '/runs?event=workflow_run&head_sha=' + sha + '&per_page=100')?.workflow_runs;
      const run = selectPrivateRun(runs, dependency, sha);
      const jobs = run?.status === 'completed' && run.conclusion === 'success'
        ? request(base + 'runs/' + run.id + '/attempts/' + run.run_attempt
          + '/jobs?per_page=100')?.jobs : null;
      const outcome = assessPrivateRun(run, jobs, dependency);
      if (outcome.state === 'failed') {
        throw new Error(dependency.workflow + ': ' + outcome.reason);
      }
      if (outcome.state !== 'ready') pending.push(dependency.workflow + ': ' + outcome.reason);
    }
    if (pending.length === 0) {
      assert.equal(request('repos/' + repository + '/git/ref/heads/main')?.object?.sha, sha,
        'Main advanced after private release coordination');
      log('Both private Workers attest completed exact-main release: ' + sha);
      return;
    }
    const signature = pending.join('; ');
    if (signature !== previousPending) {
      log('Waiting for exact-main private releases: ' + signature);
      previousPending = signature;
    }
    if (attempt < attempts) await sleep(intervalMs);
  }
  throw new Error('Private Worker releases not attested within bounded readiness window');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!['workflow_run', 'workflow_dispatch'].includes(process.env.GITHUB_EVENT_NAME)) {
    throw new Error('Untrusted frontend release event');
  }
  await awaitPrivateDependencies({
    sha: process.env.EXPECTED_SHA,
    repository: process.env.GITHUB_REPOSITORY,
  });
}
