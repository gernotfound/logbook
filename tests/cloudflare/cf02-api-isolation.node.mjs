import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { validateIsolatedWorkers, validateIsolatedKindeCandidate } from '../../scripts/check-cloudflare-api-isolation.mjs';
import publicEntry from '../../cloudflare/auth-proxy.mjs';
import { PUBLIC_D1_ROUTES } from '../../cloudflare/public-d1-route-list.mjs';
import { githubApiArgs, privateDeploymentPaths, mustDeployPrivateWorker, planFromGit, planVerifiedPrivateRelease, verifyFrontendPrivateReady } from '../../scripts/cloudflare-private-deploy-plan.mjs';

const api = JSON.parse(readFileSync('cloudflare/api/wrangler.isolated.jsonc', 'utf8'));
const gate = JSON.parse(readFileSync('cloudflare/auth/wrangler.isolated.jsonc', 'utf8'));
const validate = (a, g) => validateIsolatedWorkers(a, g);

void test('private deploy workflow installs locked packages before importing Worker runtime in tests', () => {
  for (const [workflow, stepName] of [
    ['cloudflare-api-isolated', 'Audit dependency install and verify private config'],
    ['cloudflare-kinde-private', 'Test private configuration and provider verifier'],
  ]) {
    const source = readFileSync(new URL('../../.github/workflows/' + workflow + '.yml', import.meta.url), 'utf8');
    const start = source.indexOf('      - name: ' + stepName);
    assert.ok(start >= 0, workflow + ' required dependency verification step missing');
    const next = source.indexOf('\n      - name:', start + 1);
    assert.ok(next > start, workflow + ' required verification step not bounded');
    const step = source.slice(start, next);
    const guard = step.indexOf('node scripts/check-install-scripts.mjs');
    const install = step.indexOf('npm ci');
    const importedTest = step.indexOf('node --test ');
    assert.ok(guard >= 0 && install > guard && importedTest > install,
      workflow + ' must audit install scripts, install, THEN import tested Worker modules');
    assert.match(step, /node scripts\/check-cloudflare-api-isolation\.mjs/,
      workflow + ' isolation config guard must remain');
    assert.match(step, /tests\/cloudflare\/cf02-api-isolation\.node\.mjs/,
      workflow + ' must keep the actual API isolation regression');
  }
});

void test('workflow run inventory is reduced before gh returns data without dropping gate identity fields', () => {
  for (const workflow of ['verification', 'cloudflare-api-isolated', 'cloudflare-kinde-private']) {
    const path = 'repos/' + repo + '/actions/workflows/' + workflow + '.yml/runs?per_page=100';
    const args = githubApiArgs(path);
    assert.deepEqual(args.slice(0, 3), ['api', path, '--jq']);
    const projection = args[3];
    assert.match(projection, /^\{workflow_runs: \[\.workflow_runs\[\] \| /);
    for (const field of ['id', 'run_attempt', 'head_sha', 'head_branch', 'path',
      'event', 'status', 'conclusion', 'repository', 'head_repository', 'full_name']) {
      assert.ok(projection.includes(field), field + ' must survive the projection');
    }
    assert.ok(projection.length < 300);
    assert.doesNotMatch(projection, /head_commit|pull_requests|actor|permissions|logs_url/);
  }
  for (const path of [
    'repos/' + repo + '/actions/runs/42',
    'repos/' + repo + '/actions/runs/42/attempts/1/jobs?per_page=100',
    'repos/' + repo + '/actions/workflows/verification.yml/runs?per_page=50',
    'repos/' + repo + '/actions/workflows/other.yml/runs?per_page=100',
  ]) {
    assert.deepEqual(githubApiArgs(path), ['api', path]);
  }
});

void test('deployed frontend imports the strict public admission gateway, never pilot-only or synthetic transports', () => {
  const entrypoint = readFileSync(new URL('../../cloudflare/auth-proxy.mjs', import.meta.url), 'utf8');
  assert.match(entrypoint, /import \{ routePublicFitnessFirstPartyApi \} from '\.\/first-party-api-candidate\.mjs'/);
  assert.match(entrypoint, /return routePublicFitnessFirstPartyApi\(request, \{/);
  assert.doesNotMatch(entrypoint, /route(?:Candidate|PilotAdmitted)FirstPartyApi\b/);
});

void test('public identity-only ingress cannot reach either private admission proof or fitness via forged flags', async () => {
  let forwarded = 0;
  const service = { async fetch() { forwarded++; return Response.json({ accepted: true }, {
    headers: { 'cache-control': 'no-store' },
  }); } };
  const env = {
    APP_ORIGIN: 'https://thelogbook.me',
    D1_API: service, KINDE_HTTP: service,
    CF07_PUBLIC_FITNESS_ACCESS: 'enabled',
    CF07_PILOT_ACCESS: 'enabled',
    CF07_PILOT_OWNER_SHA256: 'a'.repeat(64),
    CF08_IDENTITY_RECOVERY_FENCE: 'enabled',
  };
  for (const path of [...PUBLIC_D1_ROUTES, '/__internal/pilot-authorize', '/__internal/fitness-authorize', '/v1/sync/hidden']) {
    const response = await publicEntry.fetch(new Request('https://thelogbook.me' + path, {
      method: 'POST', headers: {
        origin: 'https://thelogbook.me',
        'content-type': 'application/json',
        'x-pilot-owner': 'owner-of-my-choice',
        'x-logbook-private-pilot-recheck': 'v2',
      },
      body: '{}',
    }), env);
    assert.equal(response.status, 404, path);
    assert.equal(response.headers.get('cache-control'), 'no-store', path);
  }
  assert.equal(forwarded, 0, 'no private Worker should receive a hidden fitness request');
});

void test('isolated Workers share the approved EU app and independent Recovery D1 via private binding', () => {
  assert.deepEqual(validate(api, gate), []);
});
void test('rejects accidental Worker public exposure', () => {
  for (const change of [
    { workers_dev: true }, { preview_urls: true },
    { routes: [{ pattern: 'thelogbook.me/api/*' }] },
    { assets: { directory: '../dist' } },
  ]) assert.notDeepEqual(validate({ ...api, ...change }, gate), []);
});
void test('rejects database substitutions and missing private authorization', () => {
  assert.notDeepEqual(validate({ ...api, d1_databases: [{ ...api.d1_databases[0], database_id: 'different' }] }, gate), []);
  assert.notDeepEqual(validate({ ...api, services: [] }, gate), []);
  assert.notDeepEqual(validate(api, { ...gate, d1_databases: [] }), []);
  for (const altered of [
    api.d1_databases.slice(0, 1),
    [{ ...api.d1_databases[0] }, { ...api.d1_databases[1], database_id: 'untrusted' }],
    [{ ...api.d1_databases[0] }, { ...api.d1_databases[1], database_id: api.d1_databases[0].database_id }],
    [{ ...api.d1_databases[0] }, { ...api.d1_databases[1], binding: 'DB' }],
  ]) assert.notDeepEqual(validate({ ...api, d1_databases: altered }, gate), []);
  for (const altered of [
    gate.d1_databases.slice(0, 1),
    [{ ...gate.d1_databases[0] }, { ...gate.d1_databases[1], database_id: 'foreign' }],
    [{ ...gate.d1_databases[0] }, { ...gate.d1_databases[1], database_id: gate.d1_databases[0].database_id }],
  ]) assert.notDeepEqual(validate(api, { ...gate, d1_databases: altered }), []);

});
void test('rejects missing rate limiter, origin changes and injected vars', () => {
  assert.notDeepEqual(validate(api, { ...gate, ratelimits: [] }), []);
  assert.notDeepEqual(validate({ ...api, vars: { ...api.vars, API_ORIGIN: 'https://candidate.invalid' } }, gate), []);
  assert.notDeepEqual(validate({ ...api, vars: { ...api.vars, EXTRA_SECRET: 'bad' } }, gate), []);
});

const kinde = JSON.parse(readFileSync('cloudflare/auth/wrangler.kinde.isolated.jsonc', 'utf8'));
const frontend = JSON.parse(readFileSync('cloudflare/wrangler.jsonc', 'utf8'));

void test('private Worker releases preserve externally managed Recovery generation and guard variables', () => {
  for (const [label, config] of [['api', api], ['auth-gate', gate], ['kinde', kinde]]) {
    assert.equal(config.keep_vars, true, label + ': dashboard Recovery pin must survive Wrangler deploy');
    for (const key of ['CF06_RECOVERY_GENERATION', 'CF08_IDENTITY_RECOVERY_FENCE']) {
      assert.equal(Object.hasOwn(config.vars ?? {}, key), false,
        label + ': Recovery state may not be hardcoded in Git');
    }
  }
  for (const altered of [undefined, false]) {
    const noKeep = source => {
      const modified = { ...source };
      if (altered === undefined) delete modified.keep_vars;
      else modified.keep_vars = altered;
      return modified;
    };
    assert.notDeepEqual(validate(noKeep(api), gate), [], 'API pin preservation must be required');
    assert.notDeepEqual(validate(api, noKeep(gate)), [], 'AuthGate pin preservation must be required');
    assert.notDeepEqual(validateIsolatedKindeCandidate(noKeep(kinde), gate, frontend), [],
      'Kinde pin preservation must be required');
  }
});


void test('Kinde Worker candidate pins the app and separate Recovery EU D1 and private Auth Gate', () => {
  assert.deepEqual(validateIsolatedKindeCandidate(kinde, gate, frontend), []);
});
void test('pre-activation Kinde rejects public routes, wrong storage, no rate limiter or checked-in secrets', () => {
  for (const wrong of [
    { ...kinde, workers_dev: true },
    { ...kinde, preview_urls: true },
    { ...kinde, routes: [{ pattern: 'thelogbook.me/api/*' }] },
    { ...kinde, assets: { directory: '../dist' } },
    { ...kinde, services: [] },
    { ...kinde, d1_databases: [{ ...kinde.d1_databases[0], database_id: 'wrong' }] },
    { ...kinde, d1_databases: kinde.d1_databases.slice(0, 1) },
    { ...kinde, d1_databases: [{ ...kinde.d1_databases[0] }, { ...kinde.d1_databases[1], database_id: 'wrong' }] },
    { ...kinde, d1_databases: [{ ...kinde.d1_databases[0] }, { ...kinde.d1_databases[1], database_id: kinde.d1_databases[0].database_id }] },
    { ...kinde, ratelimits: [] },
    { ...kinde, vars: { APP_ORIGIN: 'https://wrong.example' } },
    { ...kinde, vars: { ...kinde.vars, KINDE_CLIENT_SECRET: 'synthetic-do-not-use' } },
    { ...kinde, observability: { enabled: true } },
  ]) assert.notDeepEqual(validateIsolatedKindeCandidate(wrong, gate, frontend), []);
  assert.notDeepEqual(validateIsolatedKindeCandidate(kinde, { ...gate, name: 'wrong-gate' }, frontend), []);
  assert.notDeepEqual(validateIsolatedKindeCandidate(kinde, gate, {
    ...frontend, assets: { ...frontend.assets, run_worker_first: ['/__/auth', '/__/auth/*', '/api/auth/*'] },
  }), []);
});

void test('enumerated frontend rejects wrong D1 routes and unapproved service or secret bindings', () => {
  for (const wrong of [
    { ...frontend, services: [] },
    { ...frontend, services: [{ binding: 'KINDE_HTTP', service: 'untrusted' }] },
    { ...frontend, services: [...frontend.services, { binding: 'D1_API', service: 'untrusted' }] },
    { ...frontend, services: frontend.services.map(s => s.binding === 'D1_API' ? { ...s, service: 'untrusted' } : s) },
    { ...frontend, vars: { ...frontend.vars, KINDE_CLIENT_SECRET: 'forbidden' } },
    { ...frontend, vars: { ...frontend.vars, D1_TEST_OWNER_SHA256: '0'.repeat(64) } },
    { ...frontend, vars: { ...frontend.vars, D1_TEST_EXPIRES_AT: 'not-a-date' } },
    { ...frontend, vars: { ...frontend.vars, D1_TEST_EXPIRES_AT: '2026-02-30T00:00:00Z' } },
    { ...frontend, vars: { ...frontend.vars, D1_GATEWAY_ENABLED: 'true' } },
    { ...frontend, assets: { ...frontend.assets, run_worker_first:
      frontend.assets.run_worker_first.filter(path => path !== '/api/auth/kinde/register') } },
    { ...frontend, assets: { ...frontend.assets, run_worker_first: [
      ...frontend.assets.run_worker_first, '/v1/consent/*',
    ] } },
    { ...frontend, assets: { ...frontend.assets, run_worker_first: [
      '/__/auth', '/__/auth/*', '/api/auth/*',
    ] } },
  ]) {
    assert.notDeepEqual(validateIsolatedKindeCandidate(kinde, gate, wrong), []);
  }
});


function importedPrivateSources(entry) {
  const pending = [resolve(entry)];
  const visited = new Set();
  while (pending.length) {
    const absolute = pending.pop();
    const path = relative('.', absolute).replaceAll('\\', '/');
    assert.ok(path && !path.startsWith('../') && !isAbsolute(path), 'external import: ' + path);
    if (visited.has(path)) continue;
    visited.add(path);
    const source = readFileSync(absolute, 'utf8');
    for (const match of source.matchAll(/\b(?:from|import)\s*(?:\(\s*)?['"](\.{1,2}\/[^'"]+\.mjs)['"]/g)) {
      pending.push(resolve(dirname(absolute), match[1]));
    }
  }
  return [...visited].sort();
}

function missingPrivateSources(paths, sources) {
  return sources.filter(file => !paths.some(pattern =>
    pattern.endsWith('/**') ? file.startsWith(pattern.slice(0, -3) + '/') : file === pattern));
}

void test('private main-only deployments cover every local module in their static import closure', () => {
  const apiPaths = privateDeploymentPaths('.github/workflows/cloudflare-api-isolated.yml');
  const kindePaths = privateDeploymentPaths('.github/workflows/cloudflare-kinde-private.yml');
  const apiSources = [...new Set([
    ...importedPrivateSources('cloudflare/api/worker.mjs'),
    ...importedPrivateSources('cloudflare/auth/session-gate.mjs'),
    ...importedPrivateSources('cloudflare/auth/kinde-http-worker.mjs'),
  ])].sort();
  const kindeSources = importedPrivateSources('cloudflare/auth/kinde-http-worker.mjs');
  assert.deepEqual(missingPrivateSources(apiPaths, apiSources), []);
  assert.deepEqual(missingPrivateSources(kindePaths, kindeSources), []);

  // A missing trigger for a transitive dependency must fail this test even
  // when the entrypoint itself remains covered by its own workflow path.
  for (const [pattern, source] of [
    ['cloudflare/api-route-policy.mjs', 'cloudflare/api-route-policy.mjs'],
    ['cloudflare/recovery/**', 'cloudflare/recovery/runtime-sync-fence.mjs'],
    ['cloudflare/sql/**', 'cloudflare/sql/d1-time.mjs'],
    ['cloudflare/jobs/kinde-erasure-intent.mjs', 'cloudflare/jobs/kinde-erasure-intent.mjs'],
    ['cloudflare/jobs/kinde-inactivity-time.mjs', 'cloudflare/jobs/kinde-inactivity-time.mjs'],
    ['cloudflare/jobs/kinde-erasure-target.mjs', 'cloudflare/jobs/kinde-erasure-target.mjs'],
    ['cloudflare/jobs/kinde-erasure-keyring.mjs', 'cloudflare/jobs/kinde-erasure-keyring.mjs'],
    ['cloudflare/jobs/kinde-erasure-target-store.mjs', 'cloudflare/jobs/kinde-erasure-target-store.mjs'],
    ['cloudflare/jobs/kinde-account-erasure-requests.mjs', 'cloudflare/jobs/kinde-account-erasure-requests.mjs'],
    ['cloudflare/jobs/kinde-manual-erasure-confirmation.mjs', 'cloudflare/jobs/kinde-manual-erasure-confirmation.mjs'],
    ['cloudflare/http/**', 'cloudflare/http/strict-empty-post.mjs'],
  ]) {
    assert.ok(apiSources.includes(source), source + ': no longer reached by private API');
    assert.ok(missingPrivateSources(apiPaths.filter(path => path !== pattern), apiSources).includes(source));
  }
  assert.ok(kindeSources.includes('cloudflare/http/strict-empty-post.mjs'));
  assert.ok(kindeSources.includes('cloudflare/api-route-policy.mjs'));
  for (const source of ['cloudflare/jobs/kinde-erasure-target.mjs',
    'cloudflare/jobs/kinde-erasure-keyring.mjs',
    'cloudflare/jobs/kinde-erasure-target-store.mjs',
    'cloudflare/jobs/kinde-account-erasure-requests.mjs',
    'cloudflare/jobs/kinde-manual-erasure-confirmation.mjs']) {
    assert.ok(kindeSources.includes(source));
    assert.ok(missingPrivateSources(kindePaths.filter(path => path !== source), kindeSources).includes(source));
  }
  assert.ok(missingPrivateSources(kindePaths.filter(path => path !== 'cloudflare/api-route-policy.mjs'),
    kindeSources).includes('cloudflare/api-route-policy.mjs'));
  for (const [pattern, source] of [
    ['cloudflare/recovery/**', 'cloudflare/recovery/account-erasure-denials.mjs'],
    ['cloudflare/jobs/kinde-erasure-intent.mjs', 'cloudflare/jobs/kinde-erasure-intent.mjs'],
    ['cloudflare/jobs/kinde-inactivity-time.mjs', 'cloudflare/jobs/kinde-inactivity-time.mjs'],
  ]) {
    assert.ok(kindeSources.includes(source));
    assert.ok(missingPrivateSources(kindePaths.filter(path => path !== pattern), kindeSources).includes(source));
  }
  assert.ok(missingPrivateSources(
    kindePaths.filter(path => path !== 'cloudflare/http/**'), kindeSources,
  ).includes('cloudflare/http/strict-empty-post.mjs'));
});

void test('private Worker deployments also observe package metadata and their provider preflight scripts', () => {
  const apiPaths = privateDeploymentPaths('.github/workflows/cloudflare-api-isolated.yml');
  const kindePaths = privateDeploymentPaths('.github/workflows/cloudflare-kinde-private.yml');
  for (const paths of [apiPaths, kindePaths]) {
    for (const file of ['package.json', 'package-lock.json', 'scripts/cloudflare-private-deploy-plan.mjs',
      'scripts/check-cloudflare-api-isolation.mjs', 'scripts/check-install-scripts.mjs',
      'scripts/check-cloudflare-release-recovery.mjs', 'scripts/check-cloudflare-recovery-phase-d1.mjs',
      'scripts/verify-cloudflare-recovery-pin-attestation.mjs', 'scripts/verify-cloudflare-api-provider.mjs',
      'scripts/verify-cloudflare-kinde-private-provider.mjs']) {
      assert.ok(paths.includes(file), file);
    }
  }
  assert.ok(apiPaths.includes('scripts/verify-cloudflare-api-provider.mjs'));
  assert.ok(kindePaths.includes('scripts/verify-cloudflare-kinde-private-provider.mjs'));
  assert.ok(apiPaths.includes('scripts/verify-cloudflare-zone-routes.mjs'));
  assert.ok(kindePaths.includes('scripts/verify-cloudflare-zone-routes.mjs'));
});

void test('version-only releases skip private redeploy, but dependency or imported-code changes do not', () => {
  const paths = privateDeploymentPaths('.github/workflows/cloudflare-api-isolated.yml');
  const previousPackage = { version: '1.0.0', dependencies: { jose: '5.0.0' } };
  const currentPackage = { ...previousPackage, version: '1.1.0' };
  const previousLock = { version: '1.0.0', packages: { '': { version: '1.0.0' }, 'node_modules/jose': { version: '5.0.0' } } };
  const currentLock = { ...previousLock, version: '1.1.0', packages: { ...previousLock.packages, '': { version: '1.1.0' } } };
  const base = { changed: ['package.json', 'package-lock.json', 'src/components/Home/Unrelated.tsx'], paths,
    previousPackage, currentPackage, previousLock, currentLock };
  assert.equal(mustDeployPrivateWorker(base), false);
  for (const file of ['cloudflare/api/worker.mjs', 'cloudflare/recovery/runtime-sync-fence.mjs',
    'cloudflare/api-route-policy.mjs',
    'cloudflare/jobs/kinde-erasure-intent.mjs', 'cloudflare/jobs/kinde-inactivity-time.mjs',
    'cloudflare/jobs/kinde-erasure-target.mjs', 'cloudflare/jobs/kinde-erasure-target-store.mjs',
    'cloudflare/jobs/kinde-erasure-keyring.mjs',
    'scripts/verify-cloudflare-api-provider.mjs', 'scripts/verify-cloudflare-zone-routes.mjs']) {
    assert.equal(mustDeployPrivateWorker({ ...base, changed: [...base.changed, file] }), true);
  }
  assert.equal(mustDeployPrivateWorker({ ...base, currentPackage: {
    ...currentPackage, dependencies: { jose: '6.0.0' } } }), true);
  assert.equal(mustDeployPrivateWorker({ ...base, currentLock: {
    ...currentLock, packages: { ...currentLock.packages, 'node_modules/jose': { version: '6.0.0' } } } }), true);
  assert.equal(mustDeployPrivateWorker({ ...base, previousLock: null }), true);
  assert.equal(mustDeployPrivateWorker({ ...base, changed: [] }), true);
});

void test('multi-commit push planning includes earlier Worker changes and fails closed without a verified base', () => {
  const dir = mkdtempSync(join(tmpdir(), 'logbook-private-push-'));
  const shallow = mkdtempSync(join(tmpdir(), 'logbook-private-shallow-'));
  const workflow = '.github/workflows/cloudflare-api-isolated.yml';
  const git = (...args) => execFileSync('git', args, {
    cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  const write = (path, data) => writeFileSync(join(dir, path), data + '\n');
  const pack = { name: 'synthetic', version: '1.0.0', dependencies: { jose: '5.0.0' } };
  const lock = { version: '1.0.0', packages: {
    '': { version: '1.0.0' }, 'node_modules/jose': { version: '5.0.0' },
  } };
  const commit = label => {
    git('add', '.');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', label);
  };
  try {
    mkdirSync(join(dir, 'cloudflare/api'), { recursive: true });
    write('package.json', JSON.stringify(pack));
    write('package-lock.json', JSON.stringify(lock));
    write('cloudflare/api/worker.mjs', 'export const version = 1;');
    git('init', '-q');
    commit('initial synthetic manifest');
    const before = git('rev-parse', 'HEAD');
    write('cloudflare/api/worker.mjs', 'export const version = 2;');
    commit('update Worker');
    const lastParent = git('rev-parse', 'HEAD');
    write('package.json', JSON.stringify({ ...pack, version: '1.1.0' }));
    write('package-lock.json', JSON.stringify({
      ...lock, version: '1.1.0',
      packages: { ...lock.packages, '': { version: '1.1.0' } },
    }));
    commit('bump version only');

    assert.equal(planFromGit(workflow, lastParent, dir), false, 'a version-only range may skip deploy');
    assert.equal(planFromGit(workflow, before, dir), true, 'the full range includes an earlier Worker change');
    assert.throws(() => planFromGit(workflow, 'invalid-sha', dir), /invalid deployment base/);
    assert.throws(() => planFromGit(workflow, '0'.repeat(40), dir), /invalid deployment base/);
    // Exercise the same two-commit shallow history used by deployment.
    execFileSync('git', ['clone', '--depth', '2', '--no-local', dir, shallow], { stdio: 'ignore' });
    assert.equal(planFromGit(workflow, lastParent, shallow), false);
    assert.throws(() => planFromGit(workflow, before, shallow));

    const beforeRename = git('rev-parse', 'HEAD');
    mkdirSync(join(dir, 'archive'), { recursive: true });
    git('mv', 'cloudflare/api/worker.mjs', 'archive/worker.mjs');
    write('package.json', JSON.stringify({ ...pack, version: '1.2.0' }));
    write('package-lock.json', JSON.stringify({
      ...lock, version: '1.2.0',
      packages: { ...lock.packages, '': { version: '1.2.0' } },
    }));
    commit('move relevant Worker out of watched paths');
    assert.equal(planFromGit(workflow, beforeRename, dir), true, 'a rename must include the removed relevant path');
  } finally {
    rmSync(shallow, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

const privateWorkflow = '.github/workflows/cloudflare-api-isolated.yml';
const kindeWorkflow = '.github/workflows/cloudflare-kinde-private.yml';
const repo = 'gernotfound/logbook';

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
