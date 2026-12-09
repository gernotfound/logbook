import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planVerifiedPrivateRelease, verifyFrontendPrivateReady } from '../../scripts/cloudflare-private-deploy-plan.mjs';

export function registerPrivateReleaseTests(repo) {
  const privateWorkflow = '.github/workflows/cloudflare-api-isolated.yml';
  const kindeWorkflow = '.github/workflows/cloudflare-kinde-private.yml';

  function skippedReleaseReadback(workflow, command) {
    const start = workflow.indexOf('      - name: Verify unchanged private Worker on deploy skip\n');
    if (start < 0) return false;
    const end = workflow.indexOf('\n      - name:', start + 1);
    const step = workflow.slice(start, end < 0 ? undefined : end);
    return step.includes("        if: steps.relevance.outputs.required == 'false'\n")
      && step.includes('          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}\n')
      && step.includes('          CLOUDFLARE_ACCOUNT_ID: ${{ vars.CLOUDFLARE_ACCOUNT_ID }}\n')
      && step.trimEnd().endsWith('        run: ' + command);
  }

  void test('a version-only private release still attests live Worker isolation and secrets before succeeding', () => {
    for (const [path, command] of [
      [privateWorkflow, 'node scripts/check-cloudflare-release-recovery.mjs api'],
      [kindeWorkflow, 'node scripts/check-cloudflare-release-recovery.mjs kinde'],
    ]) {
      const source = readFileSync(path, 'utf8');
      assert.ok(skippedReleaseReadback(source, command), path);
      assert.equal(skippedReleaseReadback(source.replace("required == 'false'", "required == 'true'"), command), false);
      assert.equal(skippedReleaseReadback(source.replace('run: ' + command, 'run: echo skipped'), command), false);
      assert.equal(skippedReleaseReadback(source.replace('secrets.CLOUDFLARE_API_TOKEN', 'vars.CLOUDFLARE_API_TOKEN'), command), false);
    }
  });
  const sha = 'a'.repeat(40);
  const parentSha = 'b'.repeat(40);

  function releaseFixture({ workflowPath = privateWorkflow, runPatch = {}, gateJobs, priorRunPatch = {}, priorJobs, verificationRuns, noPrior = false, plan = () => false } = {}) {
    const common = {
      head_branch: 'main', status: 'completed', conclusion: 'success', run_attempt: 1,
      repository: { full_name: repo }, head_repository: { full_name: repo },
    };
    const run = { ...common, id: 42, head_sha: sha, event: 'push', path: '.github/workflows/verification.yml', ...runPatch };
    const mainRun = workflowPath === kindeWorkflow ? { ...run, id: 44 } : run;
    const upstream = { ...common, id: 42, head_sha: sha, event: 'workflow_run', path: privateWorkflow };
    const prior = { ...common, id: 43, head_sha: parentSha, event: 'workflow_run', path: workflowPath, ...priorRunPatch };
    const success = name => ({ name, status: 'completed', conclusion: 'success' });
    const calls = [];
    const planCalls = [];
    const jobName = workflowPath === kindeWorkflow ? 'Compile, deploy and attest Kinde HTTP Worker without public route' : 'Deploy and verify private Auth Gate + D1 API';
    const api = path => {
      calls.push(path);
      if (path.endsWith('/runs/42')) return workflowPath === kindeWorkflow ? upstream : run;
      if (path.includes('/verification.yml/runs?')) return { workflow_runs: verificationRuns ?? [mainRun] };
      if (path.includes('/runs/42/attempts/1/jobs?')) return { jobs: workflowPath === kindeWorkflow
        ? [success('Deploy and verify private Auth Gate + D1 API')]
        : gateJobs ?? [success('Main Release Gate'), success('Security / CodeQL')] };
      if (path.includes('/runs/44/attempts/1/jobs?')) return {
        jobs: gateJobs ?? [success('Main Release Gate'), success('Security / CodeQL')],
      };
      if (path.includes('/' + workflowPath.split('/').at(-1) + '/runs?')) return { workflow_runs: noPrior ? [] : [prior] };
      if (path.includes('/runs/43/attempts/1/jobs?')) return { jobs: priorJobs ?? [success(jobName)] };
      throw new Error('Unexpected GitHub API request: ' + path);
    };
    return { calls, planCalls, verificationRun: mainRun, options: { workflowPath, repository: repo, sha, baseSha: parentSha,
      runId: '42', runAttempt: '1', eventName: 'workflow_run', api, pause: async () => {},
      plan: (...args) => { planCalls.push(args); return plan(...args); } } };
  }

  void test('private Worker release rejects failed, stale, forked and non-push gate evidence before planning', async () => {
    for (const runPatch of [
      { conclusion: 'failure' }, { status: 'in_progress' }, { head_sha: parentSha },
      { head_branch: 'feature' }, { head_repository: { full_name: 'fork/logbook' } },
      { repository: { full_name: 'other/logbook' } }, { event: 'pull_request' },
      { path: '.github/workflows/other.yml' }, { run_attempt: 2 }, { id: 99 },
    ]) {
      const f = releaseFixture({ runPatch, plan: () => assert.fail('Untrusted release must not plan a deploy') });
      await assert.rejects(planVerifiedPrivateRelease(f.options), /Missing trusted completed/);
      assert.equal(f.planCalls.length, 0);
    }
    for (const gateJobs of [
      [{ name: 'Main Release Gate', status: 'completed', conclusion: 'success' }],
      [{ name: 'Security / CodeQL', status: 'completed', conclusion: 'failure' }],
      [{ name: 'Main Release Gate', status: 'completed', conclusion: 'success' },
        { name: 'Security / CodeQL', status: 'completed', conclusion: 'skipped' }],
    ]) {
      const f = releaseFixture({ gateJobs, plan: () => assert.fail('Incomplete gate must not plan a deploy') });
      await assert.rejects(planVerifiedPrivateRelease(f.options), /CodeQL/);
      assert.equal(f.planCalls.length, 0);
    }
    await assert.rejects(planVerifiedPrivateRelease({ ...releaseFixture().options, runId: '' }), /triggering verification run/);
    await assert.rejects(planVerifiedPrivateRelease({ ...releaseFixture().options, eventName: 'push' }), /Untrusted deployment trigger/);
  });

  void test('Kinde selects the newest exact-main verification from unfiltered trusted workflow history', async () => {
    const valid = releaseFixture({ workflowPath: kindeWorkflow });
    const unrelated = { ...valid.verificationRun, id: 45, head_sha: parentSha, conclusion: 'failure' };
    const wrongEvent = { ...valid.verificationRun, id: 46, event: 'pull_request' };
    const good = releaseFixture({ workflowPath: kindeWorkflow,
      verificationRuns: [wrongEvent, unrelated, valid.verificationRun] });
    assert.equal(await planVerifiedPrivateRelease(good.options), false);
    assert.ok(good.calls.some(path => path.includes('/verification.yml/runs?per_page=100')));
    assert.ok(!good.calls.some(path => path.includes('/verification.yml/runs?')
      && (path.includes('head_sha=') || path.includes('event='))));
    for (const patch of [
      { head_sha: parentSha }, { head_branch: 'feature' },
      { repository: { full_name: 'other/logbook' } },
      { head_repository: { full_name: 'fork/logbook' } },
      { path: '.github/workflows/other.yml' }, { event: 'pull_request' },
      { run_attempt: 0 },
    ]) {
      const candidate = { ...valid.verificationRun, ...patch };
      const f = releaseFixture({ workflowPath: kindeWorkflow,
        verificationRuns: [candidate], plan: () => assert.fail('Untrusted run cannot authorize release') });
      await assert.rejects(planVerifiedPrivateRelease(f.options), /Missing trusted completed/);
      assert.equal(f.planCalls.length, 0);
    }
    for (const patch of [
      { conclusion: 'failure' }, { status: 'in_progress', conclusion: null },
      { run_attempt: 0 }, { path: '.github/workflows/other.yml' },
      { repository: { full_name: 'other/logbook' } },
      { head_repository: { full_name: 'fork/logbook' } }, { id: 0 },
    ]) {
      const newer = { ...valid.verificationRun, id: 45, ...patch };
      const f = releaseFixture({ workflowPath: kindeWorkflow,
        verificationRuns: [newer, valid.verificationRun],
        plan: () => assert.fail('An older success cannot mask the newest run') });
      await assert.rejects(planVerifiedPrivateRelease(f.options), /Missing trusted completed/);
      assert.equal(f.planCalls.length, 0);
    }
    const empty = releaseFixture({ workflowPath: kindeWorkflow, verificationRuns: [] });
    await assert.rejects(planVerifiedPrivateRelease(empty.options), /Missing trusted completed/);
  });

  void test('only successful predecessor reconciliation permits a version-only skip', async () => {
    const good = releaseFixture();
    assert.equal(await planVerifiedPrivateRelease(good.options), false);
    assert.ok(good.calls.some(path => path.includes('/cloudflare-api-isolated.yml/runs?per_page=100')));
    assert.ok(!good.calls.some(path => path.includes('/cloudflare-api-isolated.yml/runs?')
      && (path.includes('head_sha=') || path.includes('event='))));
    assert.deepEqual(good.planCalls, [[privateWorkflow, parentSha]]);
    const kinde = releaseFixture({ workflowPath: kindeWorkflow });
    assert.equal(await planVerifiedPrivateRelease(kinde.options), false);
    assert.deepEqual(kinde.planCalls, [[kindeWorkflow, parentSha]]);
    for (const config of [
      { noPrior: true }, { priorRunPatch: { conclusion: 'cancelled' } },
      { priorRunPatch: { conclusion: 'failure' } }, { priorRunPatch: { head_sha: sha } },
      { priorRunPatch: { event: 'push' } },
      { priorJobs: [{ name: 'Deploy and verify private Auth Gate + D1 API', status: 'completed', conclusion: 'skipped' }] },
      { priorJobs: [] },
    ]) {
      const f = releaseFixture({ ...config, plan: () => assert.fail('Unproven predecessor cannot justify skip') });
      assert.equal(await planVerifiedPrivateRelease(f.options), true);
      assert.equal(f.planCalls.length, 0);
    }
    const predecessor = releaseFixture();
    const older = predecessor.options.api('repos/' + repo
      + '/actions/workflows/cloudflare-api-isolated.yml/runs?per_page=100').workflow_runs[0];
    for (const patch of [
      { conclusion: 'failure' }, { status: 'in_progress', conclusion: null },
      { run_attempt: 0 }, { path: kindeWorkflow },
      { repository: { full_name: 'other/logbook' } }, { id: 0 },
    ]) {
      const newer = { ...older, id: 55, ...patch };
      const f = releaseFixture({ plan: () => assert.fail('Newest invalid release cannot justify skip') });
      const guardedApi = path => path.includes('/cloudflare-api-isolated.yml/runs?')
        ? { workflow_runs: [newer, older] } : f.options.api(path);
      assert.equal(await planVerifiedPrivateRelease({ ...f.options, api: guardedApi }), true);
      assert.equal(f.planCalls.length, 0);
    }
    const unavailable = releaseFixture();
    const priorUnavailable = path => {
      if (path.includes('/cloudflare-api-isolated.yml/runs?')) throw new Error('GitHub transport failure');
      return unavailable.options.api(path);
    };
    assert.equal(await planVerifiedPrivateRelease({ ...unavailable.options, api: priorUnavailable }), true);
    assert.equal(unavailable.planCalls.length, 0);
    assert.equal(await planVerifiedPrivateRelease({ ...good.options, baseSha: '' }), true);
    assert.equal(await planVerifiedPrivateRelease(releaseFixture({ plan: () => { throw new Error('missing history'); } }).options), true);
    assert.equal(await planVerifiedPrivateRelease(releaseFixture({ plan: () => true }).options), true);
    assert.equal(await planVerifiedPrivateRelease(releaseFixture({ plan: () => undefined }).options), true);
  });

  void test('Kinde release refuses any unproven API/AuthGate predecessor on the same SHA', async () => {
    const valid = releaseFixture({ workflowPath: kindeWorkflow });
    assert.equal(await planVerifiedPrivateRelease(valid.options), false);
    for (const patch of [
      { conclusion: 'failure' }, { head_sha: parentSha }, { status: 'in_progress' },
      { event: 'workflow_dispatch' }, { path: kindeWorkflow },
      { head_repository: { full_name: 'other/logbook' } },
      { run_attempt: 2 },
    ]) {
      const f = releaseFixture({ workflowPath: kindeWorkflow, plan: () => assert.fail('No private deploy without trusted API') });
      const api = path => path.endsWith('/runs/42') ? { ...f.options.api(path), ...patch } : f.options.api(path);
      await assert.rejects(planVerifiedPrivateRelease({ ...f.options, api }), /private upstream/);
    }
    const f = releaseFixture({ workflowPath: kindeWorkflow });
    const api = path => path.includes('/runs/42/attempts/1/jobs?') ? { jobs: [
      { name: 'Deploy and verify private Auth Gate + D1 API', status: 'completed', conclusion: 'skipped' },
    ] } : f.options.api(path);
    await assert.rejects(planVerifiedPrivateRelease({ ...f.options, api }), /private upstream/);
  });

  void test('frontend requires a successful exact-SHA completed Kinde release, including a manual retry', () => {
    const base = { head_branch: 'main', head_sha: sha, status: 'completed',
      conclusion: 'success', run_attempt: 1, id: 52,
      repository: { full_name: repo }, head_repository: { full_name: repo },
      path: kindeWorkflow, event: 'workflow_run' };
    const goodJob = { name: 'Compile, deploy and attest Kinde HTTP Worker without public route',
      status: 'completed', conclusion: 'success' };
    const api = path => {
      if (path.endsWith('/runs/52')) return base;
      if (path.includes('/runs/52/attempts/1/jobs?')) return { jobs: [goodJob] };
      if (path.includes('/cloudflare-kinde-private.yml/runs?')) return { workflow_runs: [base] };
      throw new Error('Unexpected API: ' + path);
    };
    const args = { repository: repo, sha, eventName: 'workflow_run', runId: '52',
      runAttempt: '1', api };
    assert.equal(verifyFrontendPrivateReady(args), true);
    assert.equal(verifyFrontendPrivateReady({ ...args, eventName: 'workflow_dispatch' }), true);
    const manualPaths = [];
    assert.equal(verifyFrontendPrivateReady({ ...args, eventName: 'workflow_dispatch',
      api: path => { manualPaths.push(path); return api(path); } }), true);
    assert.ok(manualPaths.some(path => path.includes('/cloudflare-kinde-private.yml/runs?per_page=100')));
    assert.ok(!manualPaths.some(path => path.includes('/cloudflare-kinde-private.yml/runs?')
      && (path.includes('head_sha=') || path.includes('event='))));
    for (const patch of [
      { conclusion: 'failure' }, { status: 'in_progress' }, { head_sha: parentSha },
      { event: 'workflow_dispatch' }, { path: privateWorkflow },
      { run_attempt: 2 }, { head_branch: 'other' },
    ]) {
      const mocked = path => path.endsWith('/runs/52') ? { ...base, ...patch } : api(path);
      assert.throws(() => verifyFrontendPrivateReady({ ...args, api: mocked }), /private upstream/);
    }
    const skipped = path => path.includes('/runs/52/attempts/1/jobs?')
      ? { jobs: [{ ...goodJob, conclusion: 'skipped' }] } : api(path);
    assert.throws(() => verifyFrontendPrivateReady({ ...args, api: skipped }), /private upstream/);
    assert.throws(() => verifyFrontendPrivateReady({ ...args, eventName: 'push' }), /Untrusted/);
    assert.throws(() => verifyFrontendPrivateReady({ ...args, eventName: 'workflow_dispatch',
      api: path => path.includes('/cloudflare-kinde-private.yml/runs?')
        ? { workflow_runs: [] } : api(path) }), /Missing completed/);
    for (const recent of [
      { ...base, id: 53, conclusion: 'failure' },
      { ...base, id: 53, status: 'in_progress', conclusion: null },
      { ...base, id: 53, run_attempt: 0 },
      { ...base, id: 53, repository: { full_name: 'other/logbook' } },
      { ...base, id: 53, path: privateWorkflow },
      { ...base, id: 0 },
    ]) {
      const newest = path => path.includes('/cloudflare-kinde-private.yml/runs?')
        ? { workflow_runs: [recent, base] } : api(path);
      assert.throws(() => verifyFrontendPrivateReady({
        ...args, eventName: 'workflow_dispatch', api: newest,
      }), /Missing completed/, 'an older successful run must not mask the latest failed or pending one');
    }
  });

  void test('explicit manual Kinde deploy still requires the exact successful main gate and never skips', async () => {
    const f = releaseFixture({ plan: () => assert.fail('Manual Kinde deploy must not use relevance optimization') });
    assert.equal(await planVerifiedPrivateRelease({ ...f.options, workflowPath: kindeWorkflow, eventName: 'workflow_dispatch' }), true);
    assert.equal(f.planCalls.length, 0);
    await assert.rejects(planVerifiedPrivateRelease({ ...f.options, eventName: 'workflow_dispatch' }), /Untrusted deployment trigger/);
    await assert.rejects(planVerifiedPrivateRelease({ ...releaseFixture({ runPatch: { conclusion: 'failure' } }).options,
      workflowPath: kindeWorkflow, eventName: 'workflow_dispatch' }), /Missing trusted completed/);
  });

  void test('private release chain follows main gate then API, Kinde and frontend without polling', () => {
    for (const file of [privateWorkflow, kindeWorkflow]) {
      const workflow = readFileSync(file, 'utf8');
      assert.match(workflow, /^on:\n  workflow_run:/m);
      const upstream = file === privateWorkflow ? 'Milestone Verification'
        : 'Cloudflare Isolated D1 API (private only)';
      assert.ok(workflow.includes('workflows:\n      - ' + upstream + '\n    types:\n      - completed\n    branches:\n      - main'));
      assert.match(workflow, /github\.event\.workflow_run\.conclusion == 'success'/);
      assert.ok(workflow.includes("github.event.workflow_run.event == '"
        + (file === privateWorkflow ? 'push' : 'workflow_run') + "'"));
      assert.match(workflow, /github\.event\.workflow_run\.head_branch == 'main'/);
      assert.match(workflow, /github\.ref == 'refs\/heads\/main'/);
      assert.match(workflow, /github\.event\.workflow_run\.head_repository\.full_name == github\.repository/);
      assert.match(workflow, /EXPECTED_SHA: \$\{\{ github\.event\.workflow_run\.head_sha \|\| github\.sha \}\}/);
      assert.match(workflow, /GATE_RUN_ID: \$\{\{ github\.event\.workflow_run\.id \}\}/);
      assert.match(workflow, /GATE_RUN_ATTEMPT: \$\{\{ github\.event\.workflow_run\.run_attempt \}\}/);
      assert.match(workflow, /test "\$\{GITHUB_SHA\}" = "\$\{EXPECTED_SHA\}"/);
      assert.match(workflow, /git ls-remote --exit-code origin refs\/heads\/main/);
      assert.match(workflow, /group: cloudflare-isolated-api\n  queue: max/);
      assert.match(workflow, /set -euo pipefail\n          required="\$\(node scripts\/cloudflare-private-deploy-plan\.mjs/);
      assert.doesNotMatch(workflow, /for attempt in|sleep 15|^  push:/m);
    }
    assert.match(readFileSync(kindeWorkflow, 'utf8'), /^  workflow_dispatch:\s*$/m);
    const frontend = readFileSync('.github/workflows/cloudflare-candidate.yml', 'utf8');
    assert.match(frontend, /workflows:\n      - Cloudflare Kinde HTTP Worker \(private, main-only\)/);
    assert.doesNotMatch(frontend, /workflows:\n      - Milestone Verification/);
    assert.equal(frontend.match(/node scripts\/cloudflare-private-deploy-plan\.mjs --verify-frontend-upstream/g)?.length, 2);
    assert.equal(frontend.match(/node scripts\/cloudflare-private-deploy-plan\.mjs --verify-main-release/g)?.length, 1);
    assert.ok(frontend.indexOf('      - name: Setup Node.js')
      < frontend.indexOf('      - name: Validate main identity and successful main release gate'));
    assert.doesNotMatch(frontend, /verification\.yml\/runs\?event=push&head_sha=/);
    assert.doesNotMatch(frontend, /actions\/runs\/\$\{gate_run_id\}\/jobs/);
    assert.match(frontend, /github\.event\.workflow_run\.event == 'workflow_run'/);
    const providerProof = frontend.indexOf('      - name: Attest private Worker bindings and Recovery release state');
    const lease = frontend.indexOf('      - name: Confirm exact-main lease immediately before publishing');
    const publish = frontend.indexOf('      - name: Deploy Workers Static Assets on thelogbook.me');
    assert.ok(providerProof >= 0 && lease > providerProof && publish > lease,
      'provider readbacks and exact-main lease must precede frontend publishing');
  });
}
