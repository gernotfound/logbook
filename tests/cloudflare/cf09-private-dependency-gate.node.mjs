import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  PRIVATE_DEPENDENCIES, selectPrivateRun, assessPrivateRun, awaitPrivateDependencies,
} from '../../scripts/verify-cloudflare-private-dependencies.mjs';

const SHA = 'a'.repeat(40);
const OTHER_SHA = 'b'.repeat(40);
const REPO = 'gernotfound/logbook';

function run(dependency, overrides = {}) {
  return {
    id: dependency === PRIVATE_DEPENDENCIES[0] ? 101 : 102,
    run_number: 50,
    run_attempt: 1,
    head_sha: SHA,
    head_branch: 'main',
    path: dependency.path,
    event: 'workflow_run',
    status: 'completed',
    conclusion: 'success',
    repository: { full_name: REPO },
    head_repository: { full_name: REPO },
    ...overrides,
  };
}

function job(dependency, overrides = {}) {
  return { name: dependency.job, status: 'completed', conclusion: 'success', ...overrides };
}

function harness({ sequence, mainSequence = [SHA] } = {}) {
  let round = 0;
  let mainCalls = 0;
  const paths = [];
  const request = path => {
    paths.push(path);
    if (path === 'repos/' + REPO + '/git/ref/heads/main') {
      return { object: { sha: mainSequence[Math.min(mainCalls++, mainSequence.length - 1)] } };
    }
    for (const dep of PRIVATE_DEPENDENCIES) {
      if (path.startsWith('repos/' + REPO + '/actions/workflows/' + dep.workflow)) {
        const status = sequence?.[round]?.[dep.workflow] ?? 'success';
        return { workflow_runs: status === 'missing' ? [] : [
          run(dep, status === 'pending'
            ? { status: 'in_progress', conclusion: null } : status === 'failed'
              ? { status: 'completed', conclusion: 'failure' } : {}),
        ] };
      }
      if (path === 'repos/' + REPO + '/actions/runs/' + run(dep).id
        + '/attempts/1/jobs?per_page=100') {
        return { jobs: [job(dep)] };
      }
    }
    throw new Error('Unrecognized query: ' + path);
  };
  return {
    request, paths,
    sleep: async () => { round++; },
    log: () => {},
  };
}

void test('only trusted exact-main private workflow runs can grant readiness', () => {
  const dep = PRIVATE_DEPENDENCIES[0];
  const forged = [
    run(dep, { head_sha: OTHER_SHA, id: 501 }),
    run(dep, { head_branch: 'TEST-', id: 502 }),
    run(dep, { event: 'workflow_dispatch', id: 503 }),
    run(dep, { path: '.github/workflows/another.yml', id: 504 }),
    run(dep, { repository: { full_name: 'other/repo' }, id: 505 }),
    run(dep, { head_repository: { full_name: 'other/repo' }, id: 506 }),
    run(dep, { id: 0 }),
    run(dep, { run_attempt: 0 }),
  ];
  assert.equal(selectPrivateRun(forged, dep, SHA), null);
  assert.throws(() => selectPrivateRun(null, dep, SHA));
  assert.equal(selectPrivateRun([run(dep)], dep, SHA)?.id, run(dep).id);
});

void test('newer pending or failed attempt cannot be bypassed by older success', () => {
  const dep = PRIVATE_DEPENDENCIES[0];
  const previous = run(dep, { id: 18, run_number: 12 });
  const pending = run(dep, { id: 19, run_number: 13, status: 'in_progress', conclusion: null });
  const failed = run(dep, { id: 20, run_number: 14, conclusion: 'failure' });
  assert.equal(selectPrivateRun([previous, pending], dep, SHA)?.id, 19);
  assert.equal(assessPrivateRun(pending, null, dep).state, 'pending');
  assert.equal(selectPrivateRun([previous, failed], dep, SHA)?.id, 20);
  assert.equal(assessPrivateRun(failed, null, dep).state, 'failed');
  assert.equal(selectPrivateRun([previous, run(dep, { id: 21, run_number: 13, run_attempt: 2 })], dep, SHA)?.id, 21);
});

void test('job success, not workflow completion alone, is required', () => {
  const dep = PRIVATE_DEPENDENCIES[0];
  assert.equal(assessPrivateRun(run(dep), null, dep).state, 'pending');
  assert.equal(assessPrivateRun(run(dep), [], dep).state, 'pending');
  assert.equal(assessPrivateRun(run(dep), [job(dep, { status: 'in_progress', conclusion: null })], dep).state, 'pending');
  for (const conclusion of ['skipped', 'failure', 'cancelled']) {
    assert.equal(assessPrivateRun(run(dep), [job(dep, { conclusion })], dep).state, 'failed');
  }
  assert.equal(assessPrivateRun(run(dep), [job(dep), job(dep)], dep).state, 'failed');
  assert.equal(assessPrivateRun(run(dep), [job(dep)] , dep).state, 'ready');
});

void test('both private release jobs must finish before frontend publication is allowed', async () => {
  const h = harness({ sequence: [
    { 'cloudflare-api-isolated.yml': 'success', 'cloudflare-kinde-private.yml': 'pending' },
    { 'cloudflare-api-isolated.yml': 'success', 'cloudflare-kinde-private.yml': 'success' },
  ] });
  await awaitPrivateDependencies({ sha: SHA, request: h.request, sleep: h.sleep, log: h.log, attempts: 2 });
  assert.ok(h.paths.some(path => path.includes('cloudflare-api-isolated.yml/runs?')));
  assert.ok(h.paths.some(path => path.includes('cloudflare-kinde-private.yml/runs?')));
  assert.ok(h.paths.some(path => path.includes('/attempts/1/jobs?per_page=100')));
});

void test('failed private workflow stops without waiting or accepting another success', async () => {
  const h = harness({ sequence: [
    { 'cloudflare-api-isolated.yml': 'failed', 'cloudflare-kinde-private.yml': 'success' },
  ] });
  await assert.rejects(awaitPrivateDependencies({
    sha: SHA, request: h.request, sleep: h.sleep, log: h.log, attempts: 3,
  }), /completed with failure/);
});

void test('missing private workflow times out instead of treating live binding as sufficient', async () => {
  const h = harness({ sequence: [
    { 'cloudflare-api-isolated.yml': 'missing', 'cloudflare-kinde-private.yml': 'success' },
    { 'cloudflare-api-isolated.yml': 'missing', 'cloudflare-kinde-private.yml': 'success' },
  ] });
  await assert.rejects(awaitPrivateDependencies({
    sha: SHA, request: h.request, sleep: h.sleep, log: h.log, attempts: 2,
  }), /not attested within bounded readiness window/);
});

void test('no stale main can pass the private readiness barrier', async () => {
  const h = harness({ mainSequence: [OTHER_SHA] });
  await assert.rejects(awaitPrivateDependencies({
    sha: SHA, request: h.request, sleep: h.sleep, log: h.log, attempts: 2,
  }), /Main advanced/);
  const changedAtReadback = harness({ mainSequence: [SHA, OTHER_SHA] });
  await assert.rejects(awaitPrivateDependencies({
    sha: SHA, request: changedAtReadback.request, sleep: changedAtReadback.sleep,
    log: changedAtReadback.log, attempts: 2,
  }), /Main advanced/);
});

void test('invalid SHA, repository and malformed action responses fail closed', async () => {
  const h = harness();
  for (const invalid of ['', 'bad', OTHER_SHA + 'x']) {
    await assert.rejects(awaitPrivateDependencies({
      sha: invalid, request: h.request, log: h.log, attempts: 1,
    }));
  }
  await assert.rejects(awaitPrivateDependencies({
    sha: SHA, repository: 'wrong/repo', request: h.request, log: h.log, attempts: 1,
  }), /Unexpected release repository/);
  await assert.rejects(awaitPrivateDependencies({
    sha: SHA, request: path => path.includes('git/ref/heads/main')
      ? { object: { sha: SHA } } : { workflow_runs: null }, log: h.log, attempts: 1,
  }), /Missing GitHub private release run inventory/);
});

void test('frontend job graph compiles assets alongside private readiness and gates deploy on both', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/cloudflare-candidate.yml', import.meta.url), 'utf8');
  assert.match(workflow, /^  private-ready:\n/m);
  assert.match(workflow, /^    name: Attest exact-main private Worker release dependencies$/m);
  assert.match(workflow, /^    timeout-minutes: 50$/m);
  assert.match(workflow, /^        run: node scripts\/verify-cloudflare-private-dependencies\.mjs$/m);
  assert.match(workflow, /^    needs: \[build, private-ready\]$/m);
  assert.match(workflow, /^      actions: read$/m);
  assert.match(workflow, /^      - name: Confirm exact-main lease immediately before publishing$/m);
  assert.match(workflow, /^        run: node scripts\/verify-cloudflare-api-provider\.mjs$/m);
  assert.match(workflow, /^        run: node scripts\/verify-cloudflare-kinde-private-provider\.mjs --require-configured-oauth$/m);
});
