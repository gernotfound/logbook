import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateIsolatedWorkers, validateIsolatedKindeCandidate } from '../../scripts/check-cloudflare-api-isolation.mjs';
import publicEntry, { createPublicAuthProxy } from '../../cloudflare/auth-proxy.mjs';
import { PUBLIC_D1_ROUTES } from '../../cloudflare/public-d1-route-list.mjs';
import { githubApiArgs } from '../../scripts/cloudflare-private-deploy-plan.mjs';
import { registerPrivateDeploymentPathTests } from './api-isolation-deployment-path-cases.mjs';
import { registerPrivateReleaseTests } from './api-isolation-private-release-cases.mjs';

const repo = 'gernotfound/logbook';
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

void test('deployed frontend imports the strict public admission gateway, never synthetic transports', () => {
  const entrypoint = readFileSync(new URL('../../cloudflare/auth-proxy.mjs', import.meta.url), 'utf8');
  assert.match(entrypoint, /import \{ routePublicFitnessFirstPartyApi \} from '\.\/first-party-api-candidate\.mjs'/);
  assert.match(entrypoint, /const response = await routePublicFitnessFirstPartyApi\(request, \{/);
  assert.match(entrypoint, /if \(url\.pathname === '\/api\/auth\/kinde\/callback'\) return presentLoginCallbackFailure\(request, response\);/);
  assert.match(entrypoint, /if \(url\.pathname === '\/api\/auth\/kinde\/deletion\/callback'\) return presentDeletionCallbackFailure\(request, response\);/);
  assert.doesNotMatch(entrypoint, /routeCandidateFirstPartyApi\b/);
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
  const identityEntry = createPublicAuthProxy({ fitnessEnabled: false });
  for (const path of [...PUBLIC_D1_ROUTES, '/__internal/pilot-authorize', '/__internal/fitness-authorize', '/v1/sync/hidden']) {
    const response = await identityEntry.fetch(new Request('https://thelogbook.me' + path, {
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
  for (const entry of [publicEntry, createPublicAuthProxy({ fitnessEnabled: true })]) {
    for (const path of ['/__internal/pilot-authorize', '/__internal/fitness-authorize', '/v1/sync/hidden']) {
      const response = await entry.fetch(new Request('https://thelogbook.me' + path, {
        method: 'POST', headers: { origin: 'https://thelogbook.me', 'x-logbook-private-pilot-recheck': 'v2' },
        body: '{}',
      }), env);
      assert.equal(response.status, 404, path);
      assert.equal(response.headers.get('cache-control'), 'no-store', path);
    }
  }
  assert.equal(forwarded, 0, 'hidden proof routes are unreachable in both modes');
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

registerPrivateDeploymentPathTests();
registerPrivateReleaseTests(repo);
