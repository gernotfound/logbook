import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { privateDeploymentPaths } from '../../scripts/cloudflare-private-deploy-plan.mjs';
import { verifyPrivateKindeWorker } from '../../scripts/verify-cloudflare-kinde-private-provider.mjs';

const account = '0123456789abcdef0123456789abcdef';
const worker = 'thelogbook-cf03-kinde-http-isolated';
const prefix = '/client/v4/accounts/' + account + '/workers/scripts/' + worker;
const domainsPath = '/client/v4/accounts/' + account + '/workers/domains';
const zone = 'abcdef0123456789abcdef0123456789';
const routesPath = '/client/v4/zones/' + zone + '/workers/routes';
const id = '347ead53-e44d-4507-8c8f-94d1d3bf1fd5';
const priorId = '9aa51833-8adc-495f-bdfc-93b5542e8023';
const recoveryId = 'b06447f8-47f2-476e-9772-332af43f1c29';
const bindings = [
  { name: 'DB', type: 'd1', id, database_id: id },
  { name: 'RECOVERY_DB', type: 'd1', id: recoveryId, database_id: recoveryId },
  { name: 'AUTH_GATE', type: 'service', service: 'thelogbook-cf03-auth-gate-isolated' },
  { name: 'AUTH_RATE_LIMITER', type: 'ratelimit', namespace_id: '31004' },
  { name: 'APP_ORIGIN', type: 'plain_text', text: 'https://thelogbook.me' },
];

function fakeClient(changes = {}) {
  const calls = [];
  const request = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ path, init });
    const item = changes[path] ?? { success: true, result: path === domainsPath
      ? [{ service: 'thelogbook-frontend', hostname: 'thelogbook.me', zone_id: zone }]
      : path === routesPath ? []
      : path.endsWith('/settings') ? { bindings }
        : path.endsWith('/schedules') ? { schedules: [] }
          : { enabled: false, previews_enabled: false } };
    return { ok: (item.status ?? 200) < 400, status: item.status ?? 200,
      json: async () => item };
  };
  return { request, calls };
}

const args = client => ({ account, bearer: 'synthetic-bearer', request: client.request });

void test('reads exact private binding set and URL isolation, without SQL writes', async () => {
  const client = fakeClient();
  await verifyPrivateKindeWorker(args(client));
  assert.deepEqual(client.calls.map(c => c.path).sort(),
    [prefix + '/settings', prefix + '/subdomain', prefix + '/schedules', domainsPath, routesPath].sort());
  assert.ok(client.calls.every(c => c.init.method === 'GET'
    && c.init.headers.Authorization === 'Bearer synthetic-bearer'));
});

void test('refuses every absent or altered binding, including malicious secret injection', async () => {
  for (const name of ['DB', 'RECOVERY_DB', 'AUTH_GATE', 'AUTH_RATE_LIMITER', 'APP_ORIGIN']) {
    const client = fakeClient({ [prefix + '/settings']: {
      success: true, result: { bindings: bindings.filter(b => b.name !== name) },
    } });
    await assert.rejects(verifyPrivateKindeWorker(args(client)), /missing or unapproved/);
  }
  for (const altered of [
    bindings.map(b => b.name === 'DB' ? { ...b, id: 'wrong' } : b),
    bindings.map(b => b.name === 'RECOVERY_DB' ? { ...b, id: 'wrong' } : b),
    bindings.map(b => b.name === 'RECOVERY_DB' ? { ...b, type: 'plain_text' } : b),
    bindings.map(b => b.name === 'AUTH_GATE' ? { ...b, service: 'wrong' } : b),
    bindings.map(b => b.name === 'AUTH_RATE_LIMITER' ? { ...b, namespace_id: 'wrong' } : b),
    bindings.map(b => b.name === 'APP_ORIGIN' ? { ...b, text: 'https://wrong.invalid' } : b),
    [...bindings, { name: 'PRODUCTION_SECRET', type: 'secret_text' }],
  ]) {
    const client = fakeClient({ [prefix + '/settings']: {
      success: true, result: { bindings: altered },
    } });
    await assert.rejects(verifyPrivateKindeWorker(args(client)));
  }
});

void test('fails closed on public workers.dev, preview and unverified provider responses', async () => {
  for (const result of [
    { enabled: true, previews_enabled: false },
    { enabled: false, previews_enabled: true },
    {},
  ]) {
    const client = fakeClient({ [prefix + '/subdomain']: { success: true, result } });
    await assert.rejects(verifyPrivateKindeWorker(args(client)));
  }
  const missing = fakeClient({ [prefix + '/settings']: {
    success: false, status: 404, result: null,
  } });
  await assert.rejects(verifyPrivateKindeWorker(args(missing)), /HTTP 404/);
  const denied = fakeClient({ [prefix + '/settings']: {
    success: false, status: 403, result: null,
  } });
  await assert.rejects(verifyPrivateKindeWorker(args(denied)), /HTTP 403/);
  const malformed = fakeClient({ [prefix + '/settings']: {
    success: false, result: { bindings },
  } });
  await assert.rejects(verifyPrivateKindeWorker(args(malformed)), /readback failed/);
});

void test('fails closed on an attached domain, scheduled trigger or missing provider inventories', async () => {
  for (const result of [
    [{ service: worker, hostname: 'unapproved.example' }],
    null, {}, [{ hostname: 'unknown.example' }],
  ]) {
    const client = fakeClient({ [domainsPath]: { success: true, result } });
    await assert.rejects(verifyPrivateKindeWorker(args(client)), /domain|readback failed/);
  }
  for (const result of [{ schedules: [{ cron: '0 0 * * *' }] }, {}, null]) {
    const client = fakeClient({ [prefix + '/schedules']: { success: true, result } });
    await assert.rejects(verifyPrivateKindeWorker(args(client)), /scheduled trigger|readback failed/);
  }
  const denied = fakeClient({ [domainsPath]: { status: 403, success: false } });
  await assert.rejects(verifyPrivateKindeWorker(args(denied)), /HTTP 403/);
});

void test('Kinde preflight refuses any Workers Route and unverified route permission', async () => {
  const publicRoute = fakeClient({ [routesPath]: { success: true, result: [
    { pattern: 'thelogbook.me/api/auth/*', script: worker },
  ] } });
  await assert.rejects(verifyPrivateKindeWorker(args(publicRoute)), /unapproved public Workers Route/);
  const denied = fakeClient({ [routesPath]: { status: 403, success: false } });
  await assert.rejects(verifyPrivateKindeWorker(args(denied)), /Routes readback HTTP 403/);
});

void test('deployment changes only Kinde Worker after exact-main verification and no public route', () => {
  const yml = readFileSync(
    new URL('../../.github/workflows/cloudflare-kinde-private.yml', import.meta.url),
    'utf8',
  );
  assert.match(yml, /^    branches:\n      - main$/m);
  // A change to the OAuth implementation must update the *private* live Worker,
  // not just the Static Assets frontend, after the exact-main release gate.
  const watch = privateDeploymentPaths('.github/workflows/cloudflare-kinde-private.yml');
  assert.ok(watch.includes('cloudflare/auth/**'));
  assert.ok(watch.includes('cloudflare/api/logout-worker.mjs'));
  assert.ok(watch.includes('.github/workflows/cloudflare-kinde-private.yml'));

  assert.match(yml, /github.ref == 'refs\/heads\/main'/);
  assert.match(yml, /Verify completed exact-main release and decide deployment relevance/);
  assert.match(yml, /github\.event\.workflow_run\.event == 'workflow_run'/);
  assert.match(yml, /git ls-remote --exit-code origin refs\/heads\/main/);
  assert.match(yml, /tools\/wrangler\/node_modules\/\.bin\/wrangler deploy --dry-run --config cloudflare\/auth\/wrangler\.kinde\.isolated\.jsonc/);
  assert.match(yml, /run: tools\/wrangler\/node_modules\/\.bin\/wrangler deploy --config cloudflare\/auth\/wrangler\.kinde\.isolated\.jsonc/);
  assert.match(yml, /node scripts\/check-cloudflare-release-recovery\.mjs kinde --before-worker-deploy/);
  assert.equal(
    yml.split('node scripts/check-cloudflare-release-recovery.mjs kinde').length - 1,
    3,
    'Skip, preflight and post-deploy readbacks must attest all five Kinde secrets',
  );
  assert.doesNotMatch(yml, /run: tools\/wrangler\/node_modules\/\.bin\/wrangler deploy --config cloudflare\/(?:api\/wrangler|auth\/wrangler\.isolated|wrangler\.jsonc)/);
  const preflight = yml.indexOf('name: Read back complete private OAuth bindings before deployment');
  const lease = yml.indexOf('name: Confirm exact-main lease immediately before provider write');
  const deploy = yml.indexOf('name: Deploy only the unrouted Kinde HTTP Worker');
  assert.ok(preflight > 0 && preflight < lease && lease < deploy);
  assert.doesNotMatch(yml, /route:|routes:|workers_dev: true|preview_urls: true|secret put/);
});

void test('only explicit cutover preflight tolerates prior app D1; post-deploy remains new-only', async () => {
  const previous = bindings.filter(binding => binding.name !== 'RECOVERY_DB')
    .map(binding => binding.name === 'DB'
      ? { ...binding, id: priorId, database_id: priorId } : binding);
  const client = fakeClient({ [prefix + '/settings']: {
    success: true, result: { bindings: previous },
  } });
  await assert.rejects(verifyPrivateKindeWorker(args(client)), /D1 UUID|binding/);
  await verifyPrivateKindeWorker({ ...args(client), allowPriorDb: true });
});

void test('Kinde current app binding without Recovery is only acceptable for pre-deploy', async () => {
  const path = prefix + '/settings';
  const legacy = fakeClient({ [path]: { success: true, result: {
    bindings: bindings.filter(binding => binding.name !== 'RECOVERY_DB'),
  } } });
  await assert.rejects(verifyPrivateKindeWorker(args(legacy)), /missing or unapproved/);
  await verifyPrivateKindeWorker({ ...args(legacy), allowPriorDb: true });
  const foreign = fakeClient({ [path]: { success: true, result: {
    bindings: bindings.map(b => b.name === 'RECOVERY_DB' ? { ...b, id: 'wrong' } : b),
  } } });
  await assert.rejects(verifyPrivateKindeWorker({ ...args(foreign), allowPriorDb: true }),
    /Recovery/);
});

void test('OAuth secrets are accepted only when all five names exist as server-only secrets', async () => {
  const secretNames = [
    'KINDE_ISSUER', 'KINDE_CLIENT_ID', 'KINDE_CLIENT_SECRET',
    'KINDE_API_AUDIENCE', 'KINDE_ID_TOKEN_AUDIENCE',
  ];
  const complete = [...bindings, ...secretNames.map(name => ({ name, type: 'secret_text' }))];
  const valid = fakeClient({
    [prefix + '/settings']: { success: true, result: { bindings: complete } },
  });
  await verifyPrivateKindeWorker({ ...args(valid), requireConfiguredOAuth: true });
  await assert.rejects(verifyPrivateKindeWorker({
    ...args(fakeClient()), requireConfiguredOAuth: true,
  }), /not provisioned/);
  for (const omitted of secretNames) {
    const client = fakeClient({ [prefix + '/settings']: {
      success: true,
      result: { bindings: complete.filter(item => item.name !== omitted) },
    } });
    await assert.rejects(verifyPrivateKindeWorker(args(client)), /incomplete/);
  }
  const plaintext = fakeClient({ [prefix + '/settings']: {
    success: true,
    result: { bindings: complete.map(item => item.name === 'KINDE_CLIENT_SECRET'
      ? { ...item, type: 'plain_text' } : item) },
  } });
  await assert.rejects(verifyPrivateKindeWorker(args(plaintext)));
});

const kindeVersion = 'a4d4ac7d-4c79-4af4-869c-24990c7352b2';
const kindeDeployment = 'f7d00806-6e9a-40cf-9141-4adfed160604';
const recoveryPin = { name: 'CF06_RECOVERY_GENERATION', type: 'plain_text', text: '17' };
const recoveryFence = { name: 'CF08_IDENTITY_RECOVERY_FENCE', type: 'plain_text', text: 'enabled' };

function activeKinde(extra) {
  return fakeClient({
    [prefix + '/deployments']: { success: true, result: { deployments: [{
      id: kindeDeployment, versions: [{ version_id: kindeVersion, percentage: 100 }],
    }] } },
    [prefix + '/versions/' + kindeVersion]: { success: true, result: {
      id: kindeVersion, resources: { bindings: [...bindings, ...extra] },
    } },
  });
}

void test('Kinde checks its active version and arms only after AuthGate', async () => {
  for (const [phase, extra] of [
    ['inert', []], ['pinned', [recoveryPin]], ['auth-gate-only', [recoveryPin]],
    ['armed', [recoveryPin, recoveryFence]],
  ]) {
    const client = activeKinde(extra);
    const generation = phase === 'inert' ? undefined : '17';
    await verifyPrivateKindeWorker({ ...args(client), identityRecovery: { phase, generation } });
    assert.equal(client.calls.filter(call => call.path === prefix + '/deployments').length, 2);
    assert.ok(!client.calls.some(call => call.path === prefix + '/settings'));
    assert.ok(client.calls.every(call => call.init.method === 'GET'));
  }
  for (const [phase, extra] of [
    ['auth-gate-only', [recoveryPin, recoveryFence]],
    ['armed', [recoveryPin]],
    ['armed', [recoveryFence]],
    ['pinned', [{ ...recoveryPin, text: '18' }]],
  ]) {
    await assert.rejects(verifyPrivateKindeWorker({
      ...args(activeKinde(extra)), identityRecovery: { phase, generation: '17' },
    }), /binding/);
  }
});

void test('explicit Kinde Recovery profiles reject invalid expectations before provider calls', async () => {
  const client = activeKinde([recoveryPin]);
  for (const generation of [undefined, '0', '017', '17\n', '9007199254740991', 17]) {
    await assert.rejects(verifyPrivateKindeWorker({
      ...args(client), identityRecovery: { phase: 'pinned', generation },
    }), /expected identity Recovery generation/);
  }
  await assert.rejects(verifyPrivateKindeWorker({
    ...args(client), identityRecovery: { phase: 'inert', generation: '17' },
  }), /no expected generation/);
  await assert.rejects(verifyPrivateKindeWorker({
    ...args(client), identityRecovery: { phase: 'toString', generation: '17' },
  }), /unknown identity Recovery phase/);
  await assert.rejects(verifyPrivateKindeWorker({
    ...args(client), allowPriorDb: true, identityRecovery: { phase: 'pinned', generation: '17' },
  }), /strict current/);
  assert.equal(client.calls.length, 0);
});

void test('both private release planners track the transitive lifecycle verifier and source release mode', () => {
  for (const workflow of ['cloudflare-api-isolated.yml', 'cloudflare-kinde-private.yml']) {
    const paths = privateDeploymentPaths('.github/workflows/' + workflow);
    for (const dependency of ['scripts/verify-cloudflare-erasure-provider.mjs',
      'cloudflare/jobs/production-lifecycle-schedule.mjs', 'config/public-fitness-cutover.json',
      'tools/wrangler/package.json', 'tools/wrangler/package-lock.json']) {
      assert.ok(paths.some(pattern => pattern.endsWith('/**')
        ? dependency.startsWith(pattern.slice(0, -3) + '/') : dependency === pattern),
      workflow + ': missing ' + dependency);
    }
  }
});
