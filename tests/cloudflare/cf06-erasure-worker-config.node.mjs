import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import erasureWorker from '../../cloudflare/jobs/health-erasure-worker.mjs';
import { deriveKindeOwnerId } from '../../cloudflare/auth/kinde-owner-id.mjs';
import { createKindeErasureProviderRuntime } from '../../cloudflare/jobs/kinde-erasure-provider-runtime.mjs';
import { createKindeErasureTargetCodec } from '../../cloudflare/jobs/kinde-erasure-target.mjs';
import { validateErasureCandidate } from '../../scripts/check-cloudflare-erasure-candidate.mjs';
import { verifyErasureBootstrapAbsent, verifyPrivateErasureWorker, erasureProviderReadbackDiagnostic } from '../../scripts/verify-cloudflare-erasure-provider.mjs';

const candidate = JSON.parse(readFileSync('cloudflare/jobs/wrangler.isolated.jsonc', 'utf8'));
const api = JSON.parse(readFileSync('cloudflare/api/wrangler.isolated.jsonc', 'utf8'));

void test('CF-06 scheduled-only candidate is unscheduled, unexposed and has distinct primary D1 authorities', () => {
  assert.deepEqual(validateErasureCandidate(candidate, api), []);
  assert.equal(typeof erasureWorker.scheduled, 'function');
  assert.equal(Object.hasOwn(erasureWorker, 'fetch'), false);
  assert.equal(Object.hasOwn(candidate, 'triggers'), false);
  assert.equal(Object.hasOwn(candidate, 'routes'), false);
  assert.equal(Object.hasOwn(candidate, 'vars'), false);
  // The operator Workflow is not reachable through a binding or a schedule,
  // and new orders stay off until the variable is set outside the repository.
  const workflow = candidate.exports.OperatorAccountErasure;
  for (const change of [
    { exports: undefined }, { workflows: [{ binding: 'X', name: workflow.name, class_name: 'OperatorAccountErasure' }] },
    { exports: { ...candidate.exports, OperatorAccountErasure: { ...workflow, schedules: '0 0 * * *' } } },
    { exports: { ...candidate.exports, OperatorAccountErasure: { ...workflow, jurisdiction: 'us' } } },
    { exports: { ...candidate.exports, Other: { type: 'worker' } } },
    { vars: { CF06_OPERATOR_ERASURE_ENABLED: 'enabled' } },
  ]) {
    const changed = Object.fromEntries(Object.entries({ ...candidate, ...change }).filter(([, value]) => value !== undefined));
    assert.notDeepEqual(validateErasureCandidate(changed, api), [], JSON.stringify(change));
  }
  const entrypoint = readFileSync('cloudflare/jobs/erasure-worker-entrypoint.mjs', 'utf8');
  assert.match(entrypoint, /^export default scheduledHandler;$/m);
  assert.doesNotMatch(entrypoint, /\bfetch\s*\(/);
});

void test('CF-06 scheduler stays inert without an exact, deliberate processing opt-in', async () => {
  for (const flag of [undefined, null, '', false, true, '1', 'true', 'enabled ']) {
    const env = {
      CF06_ERASURE_RUN_ENABLED: flag,
      CF06_ERASURE_RUN_MODE: 'account-application',
      get DB() { throw new Error('unexpected-primary-read'); },
      get RECOVERY_DB() { throw new Error('unexpected-recovery-read'); },
    };
    assert.deepEqual(await erasureWorker.scheduled({}, env), { outcome: 'paused' });
  }
  assert.deepEqual(await erasureWorker.scheduled({}, undefined), { outcome: 'paused' });
  for (const mode of [null, '', true, 'account', 'account-application ', 'account-provider ', 'alternating-application ', 'provider', 'inactivity']) {
    assert.deepEqual(await erasureWorker.scheduled({}, {
      CF06_ERASURE_RUN_ENABLED: 'enabled',
      CF06_ERASURE_RUN_MODE: mode,
      get DB() { throw new Error('unexpected-primary-read'); },
      get RECOVERY_DB() { throw new Error('unexpected-recovery-read'); },
    }), { outcome: 'paused' });
  }
  for (const pin of [undefined, null, '', true, 2, '0', '-2', '02', '2.0', '2e0', ' 2', '2 ', '2\n', '0x2', '9007199254740992']) {
    for (const mode of ['inactivity-dry-run', 'inactivity-enqueue']) {
      assert.deepEqual(await erasureWorker.scheduled({}, {
        CF06_ERASURE_RUN_ENABLED: 'enabled',
        CF06_ERASURE_RUN_MODE: mode,
        CF06_INACTIVITY_ENQUEUE_ENABLED: 'enabled',
        CF06_RECOVERY_GENERATION: pin,
        get DB() { throw new Error('unexpected-primary-read'); },
        get RECOVERY_DB() { throw new Error('unexpected-recovery-read'); },
      }), { outcome: 'paused' });
    }
  }
  for (const gate of [undefined, null, '', true, '1', 'true', 'enabled ']) {
    assert.deepEqual(await erasureWorker.scheduled({}, {
      CF06_ERASURE_RUN_ENABLED: 'enabled',
      CF06_ERASURE_RUN_MODE: 'inactivity-enqueue',
      CF06_INACTIVITY_ENQUEUE_ENABLED: gate,
      CF06_RECOVERY_GENERATION: '2',
      get DB() { throw new Error('unexpected-primary-read'); },
      get RECOVERY_DB() { throw new Error('unexpected-recovery-read'); },
    }), { outcome: 'paused' });
  }
  for (const gate of [undefined, null, '', true, '1', 'true', 'enabled ']) {
    assert.deepEqual(await erasureWorker.scheduled({}, {
      CF06_ERASURE_RUN_ENABLED: 'enabled', CF06_ERASURE_RUN_MODE: 'account-provider',
      CF06_PROVIDER_ERASURE_ENABLED: gate, CF06_RECOVERY_GENERATION: '2',
      get DB() { throw new Error('unexpected-primary-read'); },
      get RECOVERY_DB() { throw new Error('unexpected-recovery-read'); },
    }), { outcome: 'paused' });
  }
  for (const pin of [undefined, null, '', true, 2, '0', '02', '2e0', '9007199254740992']) {
    assert.deepEqual(await erasureWorker.scheduled({}, {
      CF06_ERASURE_RUN_ENABLED: 'enabled', CF06_ERASURE_RUN_MODE: 'account-provider',
      CF06_PROVIDER_ERASURE_ENABLED: 'enabled', CF06_RECOVERY_GENERATION: pin,
      get DB() { throw new Error('unexpected-primary-read'); },
      get RECOVERY_DB() { throw new Error('unexpected-recovery-read'); },
    }), { outcome: 'paused' });
  }
  let providerReadD1 = false;
  await assert.rejects(erasureWorker.scheduled({}, {
    CF06_ERASURE_RUN_ENABLED: 'enabled', CF06_ERASURE_RUN_MODE: 'account-provider',
    CF06_PROVIDER_ERASURE_ENABLED: 'enabled', CF06_RECOVERY_GENERATION: '2',
    get DB() { providerReadD1 = true; throw new Error('unexpected-primary-read'); },
    get RECOVERY_DB() { providerReadD1 = true; throw new Error('unexpected-recovery-read'); },
  }), /kinde-erasure-provider-config-unavailable/);
  assert.equal(providerReadD1, false);
  let requestedPrimary = false;
  await assert.rejects(erasureWorker.scheduled({}, {
    CF06_ERASURE_RUN_ENABLED: 'enabled',
    CF06_RECOVERY_GENERATION: '2',
    get RECOVERY_DB() { throw new Error('synthetic-recovery-binding'); },
    get DB() { requestedPrimary = true; throw new Error('synthetic-primary-binding'); },
  }), /synthetic-recovery-binding/);
  assert.equal(requestedPrimary, false);
});

void test('CF-06 candidate rejects accidental cron activation, new routes, secrets or incorrect database bindings', () => {
  for (const change of [
    { workers_dev: true },
    { preview_urls: true },
    { triggers: { crons: ['*/5 * * * *'] } },
    { route: 'thelogbook.me/erase' },
    { routes: [{ pattern: 'thelogbook.me/api/*' }] },
    { assets: { directory: '../dist' } },
    { services: [{ binding: 'KINDE_HTTP', service: 'thelogbook-cf03-kinde-http-isolated' }] },
    { vars: { CLOUD_ACCOUNT_KEK_V1: 'forbidden' } },
    { vars: { CF06_ERASURE_RUN_ENABLED: 'enabled', CF06_ERASURE_RUN_MODE: 'account-application' } },
    { vars: { CF06_RECOVERY_GENERATION: '2' } },
    { vars: { CF06_ERASURE_RUN_ENABLED: 'enabled', CF06_ERASURE_RUN_MODE: 'alternating-application' } },
    { vars: { CF06_ERASURE_RUN_ENABLED: 'enabled', CF06_ERASURE_RUN_MODE: 'account-provider', CF06_PROVIDER_ERASURE_ENABLED: 'enabled' } },
    { vars: { CF06_ERASURE_RUN_ENABLED: 'enabled', CF06_ERASURE_RUN_MODE: 'inactivity-dry-run', CF06_RECOVERY_GENERATION: '2' } },
    { vars: { CF06_ERASURE_RUN_ENABLED: 'enabled', CF06_ERASURE_RUN_MODE: 'inactivity-enqueue', CF06_INACTIVITY_ENQUEUE_ENABLED: 'enabled', CF06_RECOVERY_GENERATION: '2' } },
    { unsafe: { bindings: [] } },
    { d1_databases: [candidate.d1_databases[0]] },
    { d1_databases: [
      candidate.d1_databases[0], { ...candidate.d1_databases[1], database_id: candidate.d1_databases[0].database_id },
    ] },
    { d1_databases: [
      candidate.d1_databases[0], { ...candidate.d1_databases[1], binding: 'DB' },
    ] },
    { d1_databases: [
      { ...candidate.d1_databases[0], database_id: 'other' }, candidate.d1_databases[1],
    ] },
  ]) {
    assert.notDeepEqual(validateErasureCandidate({ ...candidate, ...change }, api), [], JSON.stringify(change));
  }
});

void test('CF-06 scoped M2M token is lazy, constrained and never accepted from an ambiguous response', async () => {
  const config = {
    KINDE_ISSUER: 'https://synthetic-tenant.kinde.com',
    KINDE_MANAGEMENT_CLIENT_ID: 'synthetic-client',
    KINDE_MANAGEMENT_CLIENT_SECRET: 'synthetic-secret-that-is-long-enough',
    KINDE_ERASURE_KEY_B64: Buffer.alloc(32, 7).toString('base64'),
    KINDE_ERASURE_KEY_ID: 'synthetic-v1',
  };
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const unrelated = await generateKeyPair('RS256');
  const keySet = createLocalJWKSet({ keys: [
    { ...await exportJWK(publicKey), kid: 'management-fixture', alg: 'RS256', use: 'sig' },
  ] });
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: config.KINDE_ISSUER, aud: [config.KINDE_ISSUER + '/api'],
    azp: config.KINDE_MANAGEMENT_CLIENT_ID, gty: ['client_credentials'],
    scope: 'delete:users read:users', scp: ['read:users', 'delete:users'],
    iat: now - 1, exp: now + 3600,
  };
  const signToken = (changes = {}, signer = privateKey) => new SignJWT({ ...claims, ...changes })
    .setProtectedHeader({ alg: 'RS256', kid: 'management-fixture' }).sign(signer);
  const validToken = await signToken();
  let calls = 0;
  const get = async (request) => {
    calls += 1;
    assert.equal(request.url, 'https://synthetic-tenant.kinde.com/oauth2/token');
    assert.equal(request.method, 'POST');
    assert.equal(request.redirect, 'manual');
    const params = new URLSearchParams(await request.text());
    assert.deepEqual([...params.keys()].sort(), ['audience', 'client_id', 'client_secret', 'grant_type', 'scope']);
    assert.equal(params.get('audience'), config.KINDE_ISSUER + '/api');
    assert.equal(params.get('grant_type'), 'client_credentials');
    assert.equal(params.get('scope'), 'read:users delete:users');
    // The documented successful Kinde envelope does not require scope.
    return Response.json({ token_type: 'Bearer', expires_in: 3600, access_token: validToken });
  };
  const runtime = await createKindeErasureProviderRuntime(config, get, keySet);
  assert.equal(calls, 0);
  const subject = 'kp_synthetic-provider-only';
  const uid = await deriveKindeOwnerId(config.KINDE_ISSUER, subject);
  const key = await crypto.subtle.importKey('raw', Buffer.alloc(32, 7), 'AES-GCM', false, ['encrypt']);
  const enrolled = createKindeErasureTargetCodec({ issuer: config.KINDE_ISSUER,
    keyId: config.KINDE_ERASURE_KEY_ID, key });
  assert.equal(await runtime.codec.open(uid, await enrolled.seal({ uid, subject })), subject);
  assert.equal(await runtime.accessToken(), validToken);
  assert.equal(calls, 1);
  const acceptedWithScope = await createKindeErasureProviderRuntime(config, async () =>
    Response.json({ token_type: 'Bearer', expires_in: 3600, access_token: validToken,
      scope: 'read:users delete:users' }), keySet);
  assert.equal(await acceptedWithScope.accessToken(), validToken);
  const envelope = { token_type: 'Bearer', expires_in: 3600, access_token: validToken };
  // Kinde also documents a lowercase type with an empty, unsigned scope field.
  const lowercase = await createKindeErasureProviderRuntime(config, async () =>
    Response.json({ ...envelope, token_type: 'bearer', scope: '' }), keySet);
  assert.equal(await lowercase.accessToken(), validToken);
  for (const body of [
    { ...envelope, scope: 'read:users' },
    { ...envelope, scope: 'read:users delete:users update:users' },
    { ...envelope, expires_in: 30 },
    { ...envelope, token_type: 'mac' },
    { ...envelope, token_type: undefined },
    { ...envelope, scope: '', access_token: await signToken({ scope: '' }) },
    { ...envelope, access_token: 'header\ninjection' },
    { ...envelope, access_token: await signToken({}, unrelated.privateKey) },
    ...await Promise.all([
      { scope: 'read:users' }, { scope: 'read:users delete:users update:users' },
      { scope: 'read:users read:users' }, { scope: undefined },
      { azp: 'another-application' }, { iss: 'https://other.kinde.com' },
      { aud: [config.KINDE_ISSUER + '/api/v1'] },
      { aud: [...claims.aud, 'https://unrelated.invalid/api'] },
      { gty: ['authorization_code'] }, { gty: ['client_credentials', 'authorization_code'] },
      { org_code: 'org_fixture' }, { exp: now - 30 }, { iat: now + 60 },
      { exp: undefined }, { iat: undefined },
    ].map(async change => ({ ...envelope, access_token: await signToken(change) }))),
  ]) {
    const bad = await createKindeErasureProviderRuntime(config, async () => Response.json(body), keySet);
    await assert.rejects(bad.accessToken(), /kinde-erasure-provider-token-unavailable/);
  }
  for (const response of [
    new Response(null, { status: 204 }),
    new Response(null, { status: 302, headers: { location: 'https://elsewhere.example' } }),
    new Response('not-json', { status: 200, headers: { 'content-type': 'text/plain' } }),
    Response.json({ token_type: 'Bearer', scope: 'read:users delete:users',
      expires_in: 3600, access_token: 'a'.repeat(8193) }),
  ]) {
    const bad = await createKindeErasureProviderRuntime(config, async () => response, keySet);
    await assert.rejects(bad.accessToken(), /kinde-erasure-provider-token-unavailable/);
  }
  for (const invalid of [
    { KINDE_ISSUER: 'https://attacker.invalid' },
    { KINDE_MANAGEMENT_CLIENT_SECRET: '' },
    { KINDE_ERASURE_KEY_ID: 'wrong/key' },
    { KINDE_ERASURE_KEY_B64: 'not-base64' },
  ]) {
    await assert.rejects(createKindeErasureProviderRuntime({ ...config, ...invalid }, get));
  }
});

void test('CF-06 must not silently follow an unverified alternate API target', () => {
  const different = { ...api, d1_databases: [
    { ...api.d1_databases[0], database_id: 'untrusted' }, api.d1_databases[1],
  ] };
  assert.notDeepEqual(validateErasureCandidate(candidate, different), []);
});

void test('CF-06 provider decrypts a bounded former key during rotation without accepting unknown or malformed key IDs', async () => {
  const issuer = 'https://synthetic-tenant.kinde.com';
  const activeKey = Buffer.alloc(32, 31);
  const formerKey = Buffer.alloc(32, 32);
  const configuration = {
    KINDE_ISSUER: issuer, KINDE_MANAGEMENT_CLIENT_ID: 'synthetic-client',
    KINDE_MANAGEMENT_CLIENT_SECRET: 'synthetic-secret-that-is-long-enough',
    KINDE_ERASURE_KEY_B64: activeKey.toString('base64'), KINDE_ERASURE_KEY_ID: 'key-v2',
    KINDE_ERASURE_PREVIOUS_KEY_B64: formerKey.toString('base64'),
    KINDE_ERASURE_PREVIOUS_KEY_ID: 'key-v1',
  };
  const subject = 'kp_synthetic-provider-key-rotation';
  const uid = await deriveKindeOwnerId(issuer, subject);
  const enrolled = async (keyBytes, keyId) => {
    const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt']);
    return createKindeErasureTargetCodec({ issuer, keyId, key }).seal({ uid, subject });
  };
  const old = await enrolled(formerKey, 'key-v1');
  const current = await enrolled(activeKey, 'key-v2');
  const runtime = await createKindeErasureProviderRuntime(configuration);
  assert.equal(await runtime.codec.open(uid, old), subject);
  assert.equal(await runtime.codec.open(uid, current), subject);
  await assert.rejects(async () => runtime.codec.open(uid, { ...old, keyId: 'key-v0' }), /unavailable/);
  await assert.rejects(async () => runtime.codec.open(uid, { ...old, keyId: 'key-v2' }), /unavailable/);
  const noFormerKey = await createKindeErasureProviderRuntime({ ...configuration,
    KINDE_ERASURE_PREVIOUS_KEY_B64: undefined, KINDE_ERASURE_PREVIOUS_KEY_ID: undefined,
  });
  await assert.rejects(async () => noFormerKey.codec.open(uid, old), /unavailable/);
  for (const invalid of [
    { KINDE_ERASURE_PREVIOUS_KEY_B64: undefined },
    { KINDE_ERASURE_PREVIOUS_KEY_ID: undefined },
    { KINDE_ERASURE_PREVIOUS_KEY_ID: 'key-v2' },
    { KINDE_ERASURE_PREVIOUS_KEY_B64: configuration.KINDE_ERASURE_KEY_B64 },
    { KINDE_ERASURE_PREVIOUS_KEY_ID: 'bad/key' },
    { KINDE_ERASURE_PREVIOUS_KEY_B64: 'bad-base64' },
  ]) await assert.rejects(createKindeErasureProviderRuntime({ ...configuration, ...invalid }), /config-unavailable/);
});

void test('one production schedule selects exactly one existing gated lane, unknown schedules do no work', async () => {
  const env = {
    CF06_ERASURE_RUN_ENABLED: 'enabled', CF06_ERASURE_RUN_MODE: 'production-lifecycle',
    CF06_RECOVERY_GENERATION: '2',
    get DB() { throw new Error('unexpected-primary-read'); },
    get RECOVERY_DB() { throw new Error('expected-recovery-read'); },
  };
  for (const cron of [undefined, '', '* * * * *', 'constructor', '__proto__']) {
    assert.deepEqual(await erasureWorker.scheduled({ cron }, env), { outcome: 'paused' });
  }
  assert.deepEqual(await erasureWorker.scheduled({ cron: '1-59/2 * * * *' }, env), { outcome: 'paused' });
  assert.deepEqual(await erasureWorker.scheduled({ cron: '17 * * * *' }, env), { outcome: 'paused' });
  await assert.rejects(erasureWorker.scheduled({ cron: '*/2 * * * *' }, env), /expected-recovery-read/);
  // Provider config is required before any DB access on the provider lane.
  const providerEnv = Object.create(env);
  providerEnv.CF06_PROVIDER_ERASURE_ENABLED = 'enabled';
  await assert.rejects(erasureWorker.scheduled({ cron: '1-59/2 * * * *' }, providerEnv),
    /kinde-erasure-provider-config-unavailable/);
  const inactivityEnv = Object.create(env);
  inactivityEnv.CF06_INACTIVITY_ENQUEUE_ENABLED = 'enabled';
  await assert.rejects(erasureWorker.scheduled({ cron: '17 * * * *' }, inactivityEnv), /unexpected-primary-read/);
});

void test('first provisioning refuses an existing Worker or incomplete inventory without writing', async () => {
  const account = 'a'.repeat(32);
  const known = [{ id: 'thelogbook-frontend' }];
  const call = inventory => verifyErasureBootstrapAbsent({ account, bearer: 'synthetic-read',
    request: async (url, options) => {
      assert.equal(url, 'https://api.cloudflare.com/client/v4/accounts/' + account + '/workers/scripts');
      assert.equal(options.method, 'GET');
      return Response.json(inventory);
    } });
  await call({ success: true, result: known });
  for (const inventory of [
    { success: true, result: [...known, { id: candidate.name }] },
    { success: true, result: [] },
    { success: true, result: known, result_info: { total_count: 2 } },
    { success: true, result: [null] },
    { success: false, result: known },
  ]) await assert.rejects(call(inventory));
});

void test('bootstrap workflow is manual exact-main, verifies sealed schema and never configures credentials or schedules', () => {
  const source = readFileSync(new URL('../../.github/workflows/cloudflare-erasure-bootstrap.yml', import.meta.url), 'utf8');
  assert.match(source, /on:\n  workflow_dispatch:/);
  assert.doesNotMatch(source, /workflow_run:|schedule:|push:|pull_request:/);
  assert.match(source, /if: github\.ref == 'refs\/heads\/main'/);
  assert.match(source, /^    environment: cloudflare-worker-provisioning$/m);
  assert.match(source, /^permissions:\n  contents: read\n  actions: read$/m);
  const firstGate = source.indexOf('run: node scripts/verify-cf06-d1-release-gate.mjs');
  const schema = source.indexOf('run: node scripts/verify-cloudflare-production-recovery-preflight.mjs');
  const absent = source.indexOf('run: node scripts/verify-cloudflare-erasure-provider.mjs bootstrap');
  const finalGate = source.lastIndexOf('run: node scripts/verify-cf06-d1-release-gate.mjs');
  const deploy = source.indexOf('run: tools/wrangler/node_modules/.bin/wrangler deploy --config cloudflare/jobs/wrangler.isolated.jsonc');
  const dormant = source.indexOf('run: node scripts/verify-cloudflare-erasure-provider.mjs dormant');
  assert.ok(firstGate >= 0 && schema > firstGate && absent > schema && finalGate > absent && deploy > finalGate && dormant > deploy);
  assert.doesNotMatch(source, /d1 migrations apply|secret put|CF06_ERASURE_RUN_ENABLED|triggers:|--var\b/);
  const provisionCredential = 'CLOUDFLARE_WORKER_PROVISION_TOKEN';
  const bindings = [...source.matchAll(/\$\{\{\s*secrets\.([A-Z0-9_]+)\s*\}\}/g)].map(match => match[1]);
  assert.deepEqual(bindings, ['CLOUDFLARE_D1_READ_TOKEN', 'CLOUDFLARE_WORKERS_READ_TOKEN',
    provisionCredential, 'CLOUDFLARE_WORKERS_READ_TOKEN']);
  const deployStep = source.slice(source.indexOf('      - name: Deploy only private unscheduled Worker'),
    source.indexOf('      - name: Verify active Worker remains private and dormant'));
  assert.ok(deployStep.includes('CLOUDFLARE_API_TOKEN: ${{ secrets.' + provisionCredential + ' }}'));
  const workflows = new URL('../../.github/workflows/', import.meta.url);
  for (const file of readdirSync(workflows).filter(name => /\.ya?ml$/.test(name) && name !== 'cloudflare-erasure-bootstrap.yml')) {
    const other = readFileSync(new URL(file, workflows), 'utf8');
    assert.ok(!other.includes(provisionCredential), file + ': administrative provisioning credential is not a release credential');
    assert.doesNotMatch(other, /^\s*environment:\s*cloudflare-worker-provisioning\s*$/m);
  }
});

void test('every job that reads a Cloudflare credential runs in a dedicated GitHub environment', () => {
  const workflows = new URL('../../.github/workflows/', import.meta.url);
  const environments = [];
  for (const file of readdirSync(workflows).filter(name => /\.ya?ml$/.test(name))) {
    const [head, ...jobs] = readFileSync(new URL(file, workflows), 'utf8').split(/^(?= {2}[\w-]+:\n {4}\S)/m);
    assert.doesNotMatch(head, /secrets\s*[.[]/, file + ': credentials belong to one job');
    for (const job of jobs.filter(source => /secrets\s*[.[]/.test(source))) {
      const environment = /^ {4}environment: (\S+)$/m.exec(job)?.[1];
      environments.push([file, environment]);
    }
  }
  assert.deepEqual(environments.sort(), [
    ['cloudflare-api-isolated.yml', 'cloudflare-production'],
    ['cloudflare-candidate.yml', 'cloudflare-production'],
    ['cloudflare-d1-production-migrations.yml', 'cloudflare-production'],
    ['cloudflare-erasure-bootstrap.yml', 'cloudflare-worker-provisioning'],
    ['cloudflare-kinde-private.yml', 'cloudflare-production'],
  ]);
});

void test('dormant provider readback rejects any active binding or schedule', async () => {
  const account = 'a'.repeat(32);
  const version = 'c0d0e0f0-1000-4000-8000-0123456789ab';
  const deployment = '01234567-1000-4000-8000-0123456789ab';
  const bindings = candidate.d1_databases.map(item => ({ name: item.binding, type: 'd1', id: item.database_id }));
  const call = (activeBindings = bindings, crons = [], enabled = false) => verifyPrivateErasureWorker({
    account, bearer: 'synthetic-read', request: async (url, options) => {
      assert.equal(options.method, 'GET');
      const path = new URL(url).pathname;
      let result;
      if (path.endsWith('/deployments')) result = { deployments: [{ id: deployment, versions: [{ version_id: version, percentage: 100 }] }] };
      else if (path.endsWith('/versions/' + version)) result = { id: version, resources: { bindings: activeBindings } };
      else if (path.endsWith('/subdomain')) result = { enabled, previews_enabled: false };
      else if (path.endsWith('/schedules')) result = { schedules: crons.map(cron => ({ cron })) };
      else if (path.endsWith('/workers/domains')) result = [{ service: 'thelogbook-frontend', hostname: 'thelogbook.me', zone_id: 'a'.repeat(32) }];
      else if (path.endsWith('/workers/routes')) result = [];
      else throw Error('unexpected provider endpoint');
      return Response.json({ success: true, result });
    },
  });
  await call();
  await assert.rejects(call([...bindings, { name: 'CF06_ERASURE_RUN_ENABLED', type: 'plain_text', text: 'enabled' }]));
  await assert.rejects(call(bindings, ['*/2 * * * *']));
  await assert.rejects(call(bindings, [], true));
  await assert.rejects(call([bindings[0], { ...bindings[1], id: bindings[0].id }]));
  await assert.rejects(call([...bindings, { name: 'CF06_OPERATOR_ERASURE_ENABLED', type: 'plain_text', text: 'enabled' }]),
    /binding mismatch/);
});

void test('erasure provider diagnostics identify endpoint and numeric codes without exposing response text', async () => {
  const account = 'a'.repeat(32);
  const request = async (url, options) => {
    assert.equal(options.method, 'GET');
    if (url.endsWith('/schedules')) return Response.json({ success: false,
      errors: [{ code: 10007, message: 'synthetic confidential provider payload' }, { code: 'synthetic sensitive text' }] }, { status: 200 });
    if (url.endsWith('/deployments')) return Response.json({ success: true, result: { deployments: [{
      id: '01234567-1000-4000-8000-0123456789ab', versions: [{ version_id: 'c0d0e0f0-1000-4000-8000-0123456789ab', percentage: 100 }],
    }] } });
    if (url.endsWith('/versions/c0d0e0f0-1000-4000-8000-0123456789ab')) return Response.json({ success: true, result: {
      id: 'c0d0e0f0-1000-4000-8000-0123456789ab', resources: { bindings: [] },
    } });
    return Response.json({ success: true, result: {} });
  };
  await assert.rejects(verifyPrivateErasureWorker({ account, bearer: 'synthetic-read', request }), error => {
    assert.equal(erasureProviderReadbackDiagnostic(error), 'schedules / rejected / HTTP 200 / code 10007');
    assert.doesNotMatch(error.message, /confidential|sensitive/);
    return true;
  });
});

void test('active runner update is gated by schema, signed Recovery readback and exact main, preserves vars and never bootstraps', () => {
  const source = readFileSync(new URL('../../.github/workflows/cloudflare-api-isolated.yml', import.meta.url), 'utf8');
  const schema = source.indexOf('run: node scripts/verify-sec3-d1-migration.mjs release');
  const preflight = source.indexOf('run: node scripts/check-cloudflare-release-recovery.mjs api --before-worker-deploy');
  const lease = source.indexOf('Verify main lease again immediately before provider writes');
  const runner = source.indexOf('Update existing private lifecycle runner before dependent API');
  const authGate = source.indexOf('Deploy private auth gate (no route, workers.dev or preview)');
  const api = source.indexOf('Deploy private API service binding (no public route)');
  const postflight = source.lastIndexOf('run: node scripts/check-cloudflare-release-recovery.mjs api');
  assert.ok(schema >= 0 && preflight > schema && lease > preflight && runner > lease
    && authGate > runner && api > authGate && postflight > api);
  const step = source.slice(runner, source.indexOf('      - name: Verify main lease before Auth Gate update', runner));
  assert.match(step, /vars\.LOGBOOK_PUBLIC_FITNESS_ADMISSION == 'enabled'/);
  assert.match(step, /run: tools\/wrangler\/node_modules\/\.bin\/wrangler deploy --config cloudflare\/jobs\/wrangler\.isolated\.jsonc --keep-vars/);
  assert.doesNotMatch(step, /--triggers|--schedule|--var\b|CLOUDFLARE_WORKER_PROVISION_TOKEN|secret put/);
  assert.equal(Object.hasOwn(candidate, 'triggers'), false, 'do not reconcile the live cron schedules');
});
