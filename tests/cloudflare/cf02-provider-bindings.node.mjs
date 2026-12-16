import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { verifyPrivateWorkerBindings } from '../../scripts/verify-cloudflare-api-provider.mjs';

const db = '347ead53-e44d-4507-8c8f-94d1d3bf1fd5';
const registry = 'b06447f8-47f2-476e-9772-332af43f1c29';
const priorDb = '9aa51833-8adc-495f-bdfc-93b5542e8023';
const priorRegistry = '19dad53f-0dda-4503-b161-758ac8cb7b21';
const gate = 'thelogbook-cf03-auth-gate-isolated';
const dataWorker = 'thelogbook-api-isolated';
const zone = 'abcdef0123456789abcdef0123456789';
const routesPath = '/client/v4/zones/' + zone + '/workers/routes';
const legal = [
  { name: 'API_ORIGIN', type: 'plain_text', text: 'https://thelogbook.me' },
  { name: 'CONSENT_PRIVACY_VERSION', type: 'plain_text', text: '1.3.11-draft.1' },
  { name: 'CONSENT_TERMS_VERSION', type: 'plain_text', text: '1.2.7-draft.1' },
];
const settings = {
  [gate]: { bindings: [
    ...legal,
    { type: 'd1', name: 'DB', id: db, database_id: db },
    { type: 'd1', name: 'RECOVERY_DB', id: registry, database_id: registry },
    { type: 'ratelimit', name: 'API_RATE_LIMITER', namespace_id: '31003' },
  ] },
  [dataWorker]: { bindings: [
    ...legal,
    { type: 'd1', name: 'DB', id: db, database_id: db },
    { type: 'd1', name: 'RECOVERY_DB', id: registry, database_id: registry },
    { type: 'service', name: 'AUTH_GATE', service: gate },
    { type: 'secret_text', name: 'CLOUD_ACCOUNT_KEK_V1' },
  ] },
};

function cloudflareMock(overrides = {}) {
  const calls = [];
  const request = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ path, method: init.method, headers: init.headers });
    const worker = path.includes('/workers/scripts/' + gate + '/')
      ? gate : dataWorker;
    const result = path.endsWith('/workers/domains')
      ? [{ service: 'thelogbook-frontend', hostname: 'thelogbook.me', zone_id: zone }]
      : path === routesPath ? []
      : path.endsWith('/settings') ? settings[worker]
        : path.endsWith('/schedules') ? { schedules: [] }
          : { enabled: false, previews_enabled: false };
    const value = overrides[path] ?? { success: true, result };
    return { ok: value.httpStatus === undefined || value.httpStatus < 400,
      status: value.httpStatus ?? 200, json: async () => value };
  };
  return { request, calls };
}

function args(mock) {
  return { account: '0123456789abcdef0123456789abcdef', bearer: 'synthetic-test',
    request: mock.request };
}

void test('verifies real Worker binding shapes and uses no D1 SQL permissions', async () => {
  const mock = cloudflareMock();
  await verifyPrivateWorkerBindings(args(mock));
  assert.equal(mock.calls.length, 8);
  assert.equal(mock.calls.filter(call => call.path.endsWith('/workers/domains')).length, 1);
  assert.equal(mock.calls.filter(call => call.path === routesPath).length, 1);
  assert.ok(mock.calls.every(call => call.method === 'GET'));
  assert.ok(mock.calls.every(call => call.headers.Authorization === 'Bearer synthetic-test'));
});

void test('rejects absent D1 binding, authorization service or limiter', async () => {
  for (const [name, bindingName] of [[gate, 'DB'], [gate, 'RECOVERY_DB'], [gate, 'API_RATE_LIMITER'],
    [dataWorker, 'DB'], [dataWorker, 'RECOVERY_DB'], [dataWorker, 'AUTH_GATE']]) {
    const path = '/client/v4/accounts/0123456789abcdef0123456789abcdef/workers/scripts/' + name + '/settings';
    const bindings = settings[name].bindings.filter(item => item.name !== bindingName);
    const mock = cloudflareMock({ [path]: { success: true, result: { bindings } } });
    await assert.rejects(verifyPrivateWorkerBindings(args(mock)), /binding|absent|incorrect/);
  }
});

void test('pre-deploy AuthGate without Recovery is allowed only as a transitory readback', async () => {
  const path = '/client/v4/accounts/0123456789abcdef0123456789abcdef/workers/scripts/' + gate + '/settings';
  const original = settings[gate].bindings;
  const legacy = cloudflareMock({ [path]: { success: true, result: {
    bindings: original.filter(binding => binding.name !== 'RECOVERY_DB'),
  } } });
  await assert.rejects(verifyPrivateWorkerBindings(args(legacy)), /binding/);
  await verifyPrivateWorkerBindings({ ...args(legacy), allowPriorPair: true });

  for (const bad of [
    original.map(b => b.name === 'RECOVERY_DB' ? { ...b, id: 'foreign' } : b),
    original.map(b => b.name === 'RECOVERY_DB' ? { ...b, type: 'plain_text' } : b),
    [...original, original.find(b => b.name === 'RECOVERY_DB')],
  ]) {
    const wrong = cloudflareMock({ [path]: { success: true, result: { bindings: bad } } });
    await assert.rejects(verifyPrivateWorkerBindings({ ...args(wrong), allowPriorPair: true }),
      /Recovery|binding/);
  }
});

void test('rejects wrong D1 UUID and public preview URLs', async () => {
  const prefix = '/client/v4/accounts/0123456789abcdef0123456789abcdef/workers/scripts/';
  const wrongDb = cloudflareMock({ [prefix + gate + '/settings']: {
    success: true, result: { bindings: settings[gate].bindings.map(b =>
      b.name === 'DB' ? { ...b, id: 'not-the-db' } : b) },
  } });
  await assert.rejects(verifyPrivateWorkerBindings(args(wrongDb)), /UUID/);
  const publicPreview = cloudflareMock({ [prefix + gate + '/subdomain']: {
    success: true, result: { enabled: false, previews_enabled: true },
  } });
  await assert.rejects(verifyPrivateWorkerBindings(args(publicPreview)), /preview exposed/);
});

void test('rejects HTTP 401 and provider-level failures (never treats absent proof as success)', async () => {
  const prefix = '/client/v4/accounts/0123456789abcdef0123456789abcdef/workers/scripts/';
  const unauthorized = cloudflareMock({ [prefix + gate + '/settings']: {
    success: false, httpStatus: 401,
  } });
  await assert.rejects(verifyPrivateWorkerBindings(args(unauthorized)), /HTTP 401/);
  const providerError = cloudflareMock({ [prefix + gate + '/settings']: {
    success: false, result: null,
  } });
  await assert.rejects(verifyPrivateWorkerBindings(args(providerError)), /readback failed/);
});

void test('fails closed when KEK is missing, plaintext, duplicated or provider proof is absent', async () => {
  const prefix = '/client/v4/accounts/0123456789abcdef0123456789abcdef/workers/scripts/';
  const path = prefix + dataWorker + '/settings';
  const present = settings[dataWorker].bindings;
  const candidates = [
    present.filter(binding => binding.name !== 'CLOUD_ACCOUNT_KEK_V1'),
    present.map(binding => binding.name === 'CLOUD_ACCOUNT_KEK_V1'
      ? { name: binding.name, type: 'plain_text' } : binding),
    [...present, { name: 'CLOUD_ACCOUNT_KEK_V1', type: 'secret_text' }],
    present.map(binding => binding.name === 'CLOUD_ACCOUNT_KEK_V1'
      ? { name: binding.name } : binding),
  ];
  for (const bindings of candidates) {
    const mock = cloudflareMock({ [path]: { success: true, result: { bindings } } });
    await assert.rejects(verifyPrivateWorkerBindings(args(mock)), /KEK|binding/);
  }
  for (const failed of [
    { success: false, result: null },
    { success: false, httpStatus: 403, result: null },
    { success: true, result: {} },
  ]) {
    const mock = cloudflareMock({ [path]: failed });
    await assert.rejects(verifyPrivateWorkerBindings(args(mock)));
  }
});

void test('private Worker deployment preflights and rechecks the KEK after exact-main gate', () => {
  const yml = readFileSync(new URL('../../.github/workflows/cloudflare-api-isolated.yml', import.meta.url), 'utf8');
  const verify = 'run: node scripts/check-cloudflare-release-recovery.mjs api';
  const skipReadback = yml.indexOf('name: Verify unchanged private Worker on deploy skip');
  const preflight = yml.indexOf(verify + ' --before-worker-deploy');
  const mainLease = yml.indexOf('name: Verify main lease again immediately before provider writes');
  const deployAuth = yml.indexOf('name: Deploy private auth gate');
  const secondLease = yml.indexOf('name: Verify main lease before second provider write');
  const deployApi = yml.indexOf('name: Deploy private API service binding');
  const postDeploy = yml.lastIndexOf(verify);
  assert.equal(yml.split(verify).length - 1, 3);
  assert.ok(skipReadback > yml.indexOf('Verify completed exact-main release and decide deployment relevance')
    && skipReadback < preflight);
  assert.ok(preflight > yml.indexOf('Verify completed exact-main release and decide deployment relevance')
    && preflight < mainLease && mainLease < deployAuth
    && deployAuth < secondLease && secondLease < deployApi && deployApi < postDeploy);
  assert.doesNotMatch(yml, /secret put|CLOUD_ACCOUNT_KEK_V1\s*:/);
});

void test('cutover preflight accepts only a known, correctly paired old D1 without relaxing final attestation', async () => {
  const prefix = '/client/v4/accounts/0123456789abcdef0123456789abcdef/workers/scripts/';
  const gatePrior = settings[gate].bindings.filter(binding => binding.name !== 'RECOVERY_DB')
    .map(binding => binding.name === 'DB'
      ? { ...binding, id: priorDb, database_id: priorDb } : binding);
  const apiPrior = settings[dataWorker].bindings.map(binding => binding.name === 'DB'
    ? { ...binding, id: priorDb, database_id: priorDb }
    : binding.name === 'RECOVERY_DB'
      ? { ...binding, id: priorRegistry, database_id: priorRegistry } : binding);
  const old = cloudflareMock({
    [prefix + gate + '/settings']: { success: true, result: { bindings: gatePrior } },
    [prefix + dataWorker + '/settings']: { success: true, result: { bindings: apiPrior } },
  });
  await assert.rejects(verifyPrivateWorkerBindings(args(old)), /D1 UUID|binding/);
  await verifyPrivateWorkerBindings({ ...args(old), allowPriorPair: true });
  const mixedRecovery = apiPrior.map(binding => binding.name === 'RECOVERY_DB'
    ? { ...binding, id: registry, database_id: registry } : binding);
  const inconsistent = cloudflareMock({ [prefix + dataWorker + '/settings']: {
    success: true, result: { bindings: mixedRecovery },
  } });
  await assert.rejects(verifyPrivateWorkerBindings({ ...args(inconsistent), allowPriorPair: true }),
    /independent erasure D1/);
});

void test('legal revision rollout accepts only the known prior pair at preflight, never at final readback', async () => {
  const prefix = '/client/v4/accounts/0123456789abcdef0123456789abcdef/workers/scripts/';
  const prior = name => settings[name].bindings.map(binding =>
    binding.name === 'CONSENT_PRIVACY_VERSION' ? { ...binding, text: '1.3.10' }
      : binding.name === 'CONSENT_TERMS_VERSION' ? { ...binding, text: '1.2.6' } : binding);
  const previous = {
    [prefix + gate + '/settings']: { success: true, result: { bindings: prior(gate) } },
    [prefix + dataWorker + '/settings']: { success: true, result: { bindings: prior(dataWorker) } },
  };
  for (const overrides of [previous, {
    [prefix + gate + '/settings']: previous[prefix + gate + '/settings'],
  }, {
    [prefix + dataWorker + '/settings']: previous[prefix + dataWorker + '/settings'],
  }]) {
    const mock = cloudflareMock(overrides);
    await verifyPrivateWorkerBindings({ ...args(mock), allowPriorPair: true });
    await assert.rejects(verifyPrivateWorkerBindings(args(mock)), /legal version mismatch/);
    assert.ok(mock.calls.every(call => call.method === 'GET'));
  }
  for (const [field, value] of [
    ['CONSENT_PRIVACY_VERSION', '1.3.9'],
    ['CONSENT_PRIVACY_VERSION', '1.3.11'],
    ['CONSENT_TERMS_VERSION', '1.2.4'],
    ['API_ORIGIN', 'https://other.example'],
  ]) {
    const bindings = prior(gate).map(binding => binding.name === field
      ? { ...binding, text: value } : binding);
    const mock = cloudflareMock({ [prefix + gate + '/settings']: {
      success: true, result: { bindings },
    } });
    await assert.rejects(verifyPrivateWorkerBindings({ ...args(mock), allowPriorPair: true }),
      /origin or legal version mismatch/);
  }
  const wrongType = prior(dataWorker).map(binding =>
    binding.name === 'CONSENT_TERMS_VERSION'
      ? { ...binding, type: 'secret_text' } : binding);
  const mock = cloudflareMock({ [prefix + dataWorker + '/settings']: {
    success: true, result: { bindings: wrongType },
  } });
  await assert.rejects(verifyPrivateWorkerBindings({ ...args(mock), allowPriorPair: true }),
    /origin or legal version mismatch/);
});

void test('rejects substituted or main-DB alias recovery bindings', async () => {
  const prefix = '/client/v4/accounts/0123456789abcdef0123456789abcdef/workers/scripts/';
  for (const wrong of [db, 'other']) {
    const broken = settings[dataWorker].bindings.map(binding =>
      binding.name === 'RECOVERY_DB' ? { ...binding, id: wrong, database_id: wrong } : binding);
    const mock = cloudflareMock({ [prefix + dataWorker + '/settings']: {
      success: true, result: { bindings: broken },
    } });
    await assert.rejects(verifyPrivateWorkerBindings(args(mock)), /independent erasure D1/);
  }
});

void test('refuses custom-domain exposure, scheduled jobs and missing account-wide inventories', async () => {
  const prefix = '/client/v4/accounts/0123456789abcdef0123456789abcdef/workers/';
  for (const name of [gate, dataWorker]) {
    const custom = cloudflareMock({ [prefix + 'domains']: { success: true,
      result: [{ service: 'thelogbook-frontend', hostname: 'thelogbook.me', zone_id: zone },
        { service: name, hostname: 'unapproved.example' }] } });
    await assert.rejects(verifyPrivateWorkerBindings(args(custom)), /public custom domain/);
    const scheduled = cloudflareMock({ [prefix + 'scripts/' + name + '/schedules']: { success: true,
      result: { schedules: [{ cron: '* * * * *' }] } } });
    await assert.rejects(verifyPrivateWorkerBindings(args(scheduled)), /scheduled trigger/);
  }
  for (const result of [null, {}, [{ hostname: 'unknown.example' }]]) {
    const missing = cloudflareMock({ [prefix + 'domains']: { success: true, result } });
    await assert.rejects(verifyPrivateWorkerBindings(args(missing)), /domains inventory/);
  }
  const denied = cloudflareMock({ [prefix + 'domains']: { success: false, httpStatus: 403 } });
  await assert.rejects(verifyPrivateWorkerBindings(args(denied)), /HTTP 403/);
  const missingSchedule = cloudflareMock({ [prefix + 'scripts/' + gate + '/schedules']: {
    success: true, result: {},
  } });
  await assert.rejects(verifyPrivateWorkerBindings(args(missingSchedule)), /scheduled trigger/);
});

void test('rejects zone Workers Routes and unprovable canonical zone inventory', async () => {
  for (const routes of [
    [{ id: 'route1', pattern: 'thelogbook.me/api/*', script: dataWorker }],
    [{ id: 'route2', pattern: 'thelogbook.me/*', script: null }],
  ]) {
    const injected = cloudflareMock({ [routesPath]: { success: true, result: routes } });
    await assert.rejects(verifyPrivateWorkerBindings(args(injected)), /unapproved public Workers Route/);
  }
  for (const result of [null, {}, { routes: [] }]) {
    const missing = cloudflareMock({ [routesPath]: { success: true, result } });
    await assert.rejects(verifyPrivateWorkerBindings(args(missing)), /Routes inventory unavailable/);
  }
  const denied = cloudflareMock({ [routesPath]: { success: false, httpStatus: 403 } });
  await assert.rejects(verifyPrivateWorkerBindings(args(denied)), /Routes readback HTTP 403/);
  const domainsPath = '/client/v4/accounts/0123456789abcdef0123456789abcdef/workers/domains';
  for (const domains of [
    [{ service: 'thelogbook-frontend', hostname: 'thelogbook.me' }],
    [{ service: 'thelogbook-frontend', hostname: 'thelogbook.me', zone_id: 'invalid' }],
    [{ service: 'thelogbook-frontend', hostname: 'other.example', zone_id: zone }],
  ]) {
    const invalid = cloudflareMock({ [domainsPath]: { success: true, result: domains } });
    await assert.rejects(verifyPrivateWorkerBindings(args(invalid)), /frontend|zone id/);
  }
});

void test('rejects extra, duplicate or changed legal/version bindings in private API and gate', async () => {
  const prefix = '/client/v4/accounts/0123456789abcdef0123456789abcdef/workers/scripts/';
  for (const name of [gate, dataWorker]) {
    for (const bindings of [
      [...settings[name].bindings, { name: 'UNEXPECTED', type: 'plain_text', text: 'x' }],
      [...settings[name].bindings, settings[name].bindings[0]],
      settings[name].bindings.map(binding => binding.name === 'CONSENT_PRIVACY_VERSION'
        ? { ...binding, text: '0.0.0' } : binding),
      settings[name].bindings.map(binding => binding.name === 'API_ORIGIN'
        ? { ...binding, type: 'secret_text' } : binding),
    ]) {
      const mock = cloudflareMock({ [prefix + name + '/settings']: {
        success: true, result: { bindings },
      } });
      await assert.rejects(verifyPrivateWorkerBindings(args(mock)), /binding|legal version/);
    }
  }
});

const activeGatePath =
  '/client/v4/accounts/0123456789abcdef0123456789abcdef/workers/scripts/' + gate;
const identityVersion = 'a4d4ac7d-4c79-4af4-869c-24990c7352b2';
const identityDeployment = 'f7d00806-6e9a-40cf-9141-4adfed160604';
const recoveryPin = { name: 'CF06_RECOVERY_GENERATION', type: 'plain_text', text: '17' };
const recoveryFence = { name: 'CF08_IDENTITY_RECOVERY_FENCE', type: 'plain_text', text: 'enabled' };

function gateDeployment(extra) {
  return cloudflareMock({
    [activeGatePath + '/deployments']: { success: true, result: { deployments: [{
      id: identityDeployment, versions: [{ version_id: identityVersion, percentage: 100 }],
    }] } },
    [activeGatePath + '/versions/' + identityVersion]: { success: true, result: {
      id: identityVersion, resources: { bindings: [...settings[gate].bindings, ...extra] },
    } },
  });
}

void test('AuthGate checks the requested Recovery phase on its active version', async () => {
  for (const [phase, extra] of [
    ['inert', []], ['pinned', [recoveryPin]], ['auth-gate-only', [recoveryPin, recoveryFence]],
    ['armed', [recoveryPin, recoveryFence]],
  ]) {
    const mock = gateDeployment(extra);
    const generation = phase === 'inert' ? undefined : '17';
    await verifyPrivateWorkerBindings({ ...args(mock), identityRecovery: { phase, generation } });
    assert.equal(mock.calls.filter(call => call.path === activeGatePath + '/deployments').length, 2);
    assert.ok(!mock.calls.some(call => call.path === activeGatePath + '/settings'));
    assert.ok(mock.calls.every(call => call.method === 'GET'));
  }
});

void test('AuthGate never accepts an absent, stale or out-of-sequence Recovery binding', async () => {
  for (const extra of [
    [recoveryFence],
    [recoveryPin],
    [{ ...recoveryPin, text: '18' }, recoveryFence],
    [{ ...recoveryPin, type: 'secret_text' }, recoveryFence],
    [recoveryPin, { ...recoveryFence, text: 'disabled' }],
    [recoveryPin, recoveryPin, recoveryFence],
  ]) {
    await assert.rejects(verifyPrivateWorkerBindings({
      ...args(gateDeployment(extra)), identityRecovery: { phase: 'armed', generation: '17' },
    }), /binding/);
  }
  await assert.rejects(verifyPrivateWorkerBindings({
    ...args(gateDeployment([recoveryPin, recoveryFence])),
    identityRecovery: { phase: 'pinned', generation: '17' },
  }), /binding/);
  const mock = gateDeployment([recoveryPin]);
  await assert.rejects(verifyPrivateWorkerBindings({
    ...args(mock), allowPriorPair: true, identityRecovery: { phase: 'pinned', generation: '17' },
  }), /strict current/);
  assert.equal(mock.calls.length, 0);
});

void test('AuthGate rejects split traffic and a deployment that changes during Recovery readback', async () => {
  const mock = gateDeployment([recoveryPin]);
  const path = activeGatePath + '/deployments';
  let reads = 0;
  const replaceDeployment = ({ id = identityDeployment, percentage = 100, split = false }) => ({
    ok: true, json: async () => ({ success: true, result: { deployments: [{
      id, versions: split
        ? [{ version_id: identityVersion, percentage }, { version_id: identityDeployment, percentage: 1 }]
        : [{ version_id: identityVersion, percentage }],
    }] } }),
  });
  const params = { ...args(mock), identityRecovery: { phase: 'pinned', generation: '17' } };
  await assert.rejects(verifyPrivateWorkerBindings({
    ...params, request: (url, init) => new URL(url).pathname === path
      ? replaceDeployment({ percentage: 99, split: true }) : mock.request(url, init),
  }), /one active Worker version/);
  await assert.rejects(verifyPrivateWorkerBindings({
    ...params, request: (url, init) => new URL(url).pathname === path && ++reads === 2
      ? replaceDeployment({ id: identityVersion }) : mock.request(url, init),
  }), /deployment changed/);
});
