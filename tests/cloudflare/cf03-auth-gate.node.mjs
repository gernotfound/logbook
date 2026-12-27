import assert from 'node:assert/strict';
import { applyCurrentD1Schema, applyCurrentD1RecoverySchema } from './current-d1-schema.mjs';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import gate, { hashSessionSecret } from '../../cloudflare/auth/session-gate.mjs';
import apiWorker from './retired-document-api-fixture.mjs';
import { CANDIDATE_API_ROUTE_PATHS, PUBLIC_FITNESS_ATTESTATION_PATH, PUBLIC_FITNESS_RECHECK_VALUE, candidateApiRoutePolicy, requiresCandidatePilotAdmission } from '../../cloudflare/api-route-policy.mjs';
import { BODY_LIMIT_BYTES } from '../../cloudflare/api/replica-contracts.mjs';
import { D1 } from './cloud-key-http-fixture.mjs';
import { enrollSyntheticKindeOwner, syntheticKindeOwner } from './kinde-enrollment-fixture.mjs';

const ORIGIN = 'https://app.example.invalid';
const token = Buffer.alloc(32, 7).toString('base64url');
const csrf = Buffer.alloc(32, 11).toString('base64url');

async function fixture(uid = 'account-a') {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys=ON');
  applyCurrentD1Schema(sqlite);
  const epoch = 1;
  const now = Date.now();
  sqlite.prepare('INSERT INTO sync_subjects(uid,status,consent_revision,fence_epoch) VALUES (?,?,?,?)')
    .run(uid, 'active', 1, epoch);
  sqlite.prepare('INSERT INTO sync_state(uid,revision) VALUES (?,?)').run(uid, 0);
  sqlite.prepare('INSERT INTO health_consent_acceptances(uid,consent_revision,privacy_version,terms_version,accepted_at_ms,over_18_confirmed) VALUES (?,1,?,?,?,1)')
    .run(uid, '2.5.0', '2.5.0', Date.now() - 1000);
  sqlite.prepare('INSERT INTO auth_principals(uid,status,verified_at_ms,auth_epoch) VALUES (?,?,?,?)')
    .run(uid, 'active', now - 10000, epoch);
  sqlite.prepare('INSERT INTO auth_sessions(token_hash,uid,auth_epoch,csrf_hash,issued_at_ms,idle_expires_at_ms,absolute_expires_at_ms) VALUES (?,?,?,?,?,?,?)')
    .run(await hashSessionSecret(token), uid, epoch,
      await hashSessionSecret(csrf), now - 5000, now + 60000, now + 3600000);
  let reads = 0;
  let rateChecks = 0;
  const db = {
    withSession(mode) {
      assert.equal(mode, 'first-primary');
      return {
        prepare(sql) {
          return {
            bind(...values) {
              return {
                async first() {
                  reads += 1;
                  return sqlite.prepare(sql).get(...values) ?? null;
                },
              };
            },
          };
        },
      };
    },
  };
  const env = {
    DB: db,
    API_ORIGIN: ORIGIN, CONSENT_PRIVACY_VERSION: '2.5.0', CONSENT_TERMS_VERSION: '2.5.0',
    API_RATE_LIMITER: {
      async limit({ key }) {
        rateChecks += 1;
        assert.equal(key, 'sync:' + await hashSessionSecret(token));
        return { success: true };
      },
    },
  };
  return { sqlite, env, metrics: () => ({ reads, rateChecks }) };
}

function makeRequest({ route = '/v1/sync/control', cookie = token, csrfValue, origin = ORIGIN,
  method = 'POST', url = 'https://auth-gate.internal/__internal/authorize',
  originalMethod = 'POST', body } = {}) {
  const headers = new Headers({
    origin,
    'x-original-method': originalMethod,
    'x-original-route': route,
  });
  if (cookie !== null) headers.set('cookie', '__Host-logbook_session=' + cookie);
  if (csrfValue !== undefined) headers.set('x-csrf-token', csrfValue);
  return new Request(url, { method, headers, ...(body === undefined ? {} : { body }) });
}

async function status(env, props = {}) {
  return gate.fetch(makeRequest(props), env);
}

void test('route policy covers the exact trusted D1 surface with independent authorization expectations', async () => {
  // This fixture is intentionally independent of the production manifest:
  // adding an endpoint requires an explicit review of its exposure and scope.
  const routes = [
    ['/v1/sync/control', true, false, true, 128],
    ['/v1/sync/read', true, false, true, 512],
    ['/v1/sync/scan', true, false, true, 256],
    ['/v1/sync/receipt', true, false, true, 256],
    ['/v1/sync/commit', true, true, true, 8 * 950_000 + 8_192],
    ['/v1/sync/commit/status', true, true, true, 512],
    ['/v1/sync/online/page', true, true, true, 256],
    ['/v1/sync/online/receipt', true, true, true, 512],
    ['/v1/sync/online/commit', true, true, true, 8 * 950_000 + 8_192],
    ['/v1/sync/online/bulk', true, true, true, 8 * 950_000 + 8_192],
    ['/v1/sync/online/status', true, true, true, 128],
    ['/v1/sync/online/convert/finish', true, true, true, 512],
    ['/v1/sync/replica/claim', true, true, true, 4096],
    ['/v1/sync/replica/retire', true, true, true, 4096],
    ['/v1/sync/replica/status', true, true, true, 4096],
    ['/v1/sync/replica/cancel', true, true, true, 4096],
    ['/v1/cloud-key/sync', true, true, true, 0],
    ['/v1/cloud-key/recovery-inspect', true, true, true, 0],
    ['/v1/consent/status', true, false, false, 0],
    ['/v1/consent/initial', true, true, true, 2048],
    ['/v1/consent/reaccept', true, true, true, 2048],
    ['/v1/consent/renew', true, true, true, 2048],
    ['/v1/consent/withdraw', true, true, false, 2048],
    ['/v1/cloud-key/rights-export', true, true, false, 0],
    ['/v1/rights/scan', true, true, false, 256],
    ['/v1/account/activity', true, true, false, 128],
    ['/v1/auth/logout', false, true, false, 0],
    ['/v1/auth/guest-transfer/status', false, true, false, 0],
    ['/v1/account/deletion/start', false, true, false, 0],
  ];
  assert.deepEqual([...CANDIDATE_API_ROUTE_PATHS].sort(), routes.map(row => row[0]).sort());
  const { sqlite, env } = await fixture();
  try {
    for (const [route, publicRoute, csrfRequired, emailVerifiedRequired, maxBodyBytes] of routes) {
      const policy = candidateApiRoutePolicy(route);
      assert.deepEqual(policy, { public: publicRoute,
        identityOnly: !route.startsWith('/v1/sync/')
          && route !== '/v1/cloud-key/sync' && route !== '/v1/cloud-key/recovery-inspect',
        csrfRequired, emailVerifiedRequired, maxBodyBytes }, route);
      assert.equal(requiresCandidatePilotAdmission(route),
        route.startsWith('/v1/sync/') || route === '/v1/cloud-key/sync'
          || route === '/v1/cloud-key/recovery-inspect' || route === '/v1/consent/initial'
          || route === '/v1/consent/reaccept' || route === '/v1/consent/renew',
        'pilot admission must exclude rights and lifecycle: ' + route);
      if (route.startsWith('/v1/sync/') || route === '/v1/account/activity'
        || route === '/v1/rights/scan') {
        assert.equal(BODY_LIMIT_BYTES.get(route), maxBodyBytes, `private body cap missing: ${route}`);
      }
      assert.equal((await status(env, { route, csrfValue: csrf })).status, 200, route);
      assert.equal((await status(env, { route })).status,
        csrfRequired ? 403 : 200, `CSRF contract: ${route}`);
    }
    for (const unknown of ['/v1/auth/admin', '/v1/sync/read/extra', '__proto__', 'constructor', '']) {
      assert.equal(candidateApiRoutePolicy(unknown), null, unknown);
      assert.equal((await status(env, { route: unknown, csrfValue: csrf })).status, 403, unknown);
    }
  } finally { sqlite.close(); }
});

void test('public status, snapshot and receipt traffic charge separate session budgets without exempting any phase', async () => {
  const { sqlite, env, metrics } = await fixture();
  const hash = await hashSessionSecret(token);
  let charged;
  const configured = {
    ...env, CF07_PUBLIC_FITNESS_ACCESS: 'enabled',
    API_RATE_LIMITER: { async limit({ key }) { charged = key; return { success: false }; } },
  };
  const blocked = async (request, bucket, environment = configured) => {
    charged = undefined;
    const response = await gate.fetch(request, environment);
    assert.equal(response.status, 429);
    assert.equal(charged, bucket + ':' + hash);
    assert.deepEqual(await response.json(), { error: 'rate-limited' });
  };
  try {
    await blocked(makeRequest({ route: '/v1/consent/status' }), 'status');
    const routes = [
      ['/v1/sync/control', 'sync-read'], ['/v1/sync/read', 'sync-read'], ['/v1/sync/scan', 'sync-read'],
      ['/v1/sync/receipt', 'sync-receipt'], ['/v1/sync/commit', 'sync'], ['/v1/sync/commit/status', 'sync'],
      ['/v1/sync/online/page', 'sync-read'], ['/v1/sync/online/receipt', 'sync-receipt'], ['/v1/sync/online/commit', 'sync'], ['/v1/sync/online/bulk', 'sync'],
      ['/v1/sync/online/status', 'sync-read'], ['/v1/sync/online/convert/finish', 'sync'],
      ['/v1/sync/replica/claim', 'sync'], ['/v1/cloud-key/sync', 'sync'], ['/v1/consent/initial', 'sync'],
    ];
    for (const [route, bucket] of routes) {
      const authorize = makeRequest({ route, csrfValue: csrf });
      authorize.headers.set('x-logbook-private-initial-pilot', PUBLIC_FITNESS_RECHECK_VALUE);
      await blocked(authorize, bucket);
      await blocked(makeRequest({ route, csrfValue: csrf,
        url: 'https://auth-gate.internal' + PUBLIC_FITNESS_ATTESTATION_PATH }), bucket);
    }
    await blocked(makeRequest({ route: '/v1/consent/withdraw', csrfValue: csrf }), 'sync');
    await blocked(makeRequest({ route: '/v1/consent/status' }), 'sync',
      { ...configured, CF07_PUBLIC_FITNESS_ACCESS: undefined });
    assert.equal(metrics().reads, 0, 'quota denial still occurs before application and Recovery reads');
  } finally { sqlite.close(); }
});

void test('private admission attestation binds only an enrolled Kinde owner to Recovery, not browser claims', async () => {
  const subject = 'kp_gate_attestation';
  const pilotUid = await syntheticKindeOwner(subject);
  const { sqlite, env } = await fixture(pilotUid);
  const registry = new DatabaseSync(':memory:');
  applyCurrentD1RecoverySchema(registry);
  const recoveryDb = {
    withSession(mode) {
      assert.equal(mode, 'first-primary');
      return {
        prepare(sql) {
          return {
            bind(...args) {
              return { async first() { return registry.prepare(sql).get(...args) ?? null; } };
            },
          };
        },
      };
    },
  };
  const path = 'https://auth-gate.internal' + PUBLIC_FITNESS_ATTESTATION_PATH;
  const ask = (environment, route = '/v1/sync/commit', csrfValue = csrf) =>
    status(environment, { url: path, route, csrfValue });
  try {
    const configured = {
      ...env, RECOVERY_DB: recoveryDb, API_RATE_LIMITER: { limit: async () => ({ success: true }) },
      CF07_PUBLIC_FITNESS_ACCESS: 'enabled',
      CF08_IDENTITY_RECOVERY_FENCE: 'enabled',
      CF06_RECOVERY_GENERATION: '2',
    };
    assert.equal((await ask(configured)).status, 401, 'an owner without erasure enrollment is refused');
    await enrollSyntheticKindeOwner(new D1(sqlite), subject);
    assert.equal((await ask(env)).status, 503, 'no admission config is never an implicit allow');
    for (const fail of [
      { ...configured, CF07_PUBLIC_FITNESS_ACCESS: undefined },
      { ...configured, CF07_PUBLIC_FITNESS_ACCESS: 'disabled' },
      { ...configured, CF07_PILOT_ACCESS: 'enabled' },
      { ...configured, CF07_PILOT_OWNER_SHA256: 'a'.repeat(64) },
      { ...configured, CF06_RECOVERY_GENERATION: '1' },
      { ...configured, CF08_IDENTITY_RECOVERY_FENCE: undefined },
      { ...configured, CF06_RECOVERY_GENERATION: undefined },
      { ...configured, RECOVERY_DB: undefined },
      { ...configured, RECOVERY_DB: env.DB },
    ]) {
      const response = await ask(fail);
      assert.equal(response.status, 503);
      assert.equal('uid' in await response.json(), false);
    }
    assert.equal((await ask(configured, '/v1/consent/status')).status, 403);
    assert.equal((await ask(configured, '/v1/cloud-key/rights-export')).status, 403);
    assert.equal((await ask(configured, '/v1/account/deletion/start')).status, 403);
    assert.equal((await status(configured, { url: path, route: '/v1/sync/commit' })).status, 403);
    assert.equal((await status(configured, {
      url: path, route: '/v1/sync/commit', csrfValue: 'invalid',
    })).status, 403);
    assert.equal((await ask(configured)).status, 503, 'sealed Recovery never grants pilot access');
    registry.exec("UPDATE recovery_control SET mode='open',generation=2 WHERE singleton=1");
    const approved = await ask(configured);
    assert.equal(approved.status, 204);
    assert.equal(await approved.text(), '', 'do not reveal UID or session hash');
    assert.equal(approved.headers.get('cache-control'), 'no-store');
    assert.equal((await ask(configured, '/v1/consent/initial')).status, 204);
    assert.equal((await ask(configured, '/v1/consent/reaccept')).status, 204);
    assert.equal((await ask(configured, '/v1/consent/renew')).status, 204);
    assert.equal((await ask(configured, '/v1/sync/control', undefined)).status, 204);

    // Rights and lifecycle remain accessible even after fitness admission is disabled.
    const withoutPilot = { ...env };
    assert.equal((await status(withoutPilot, {
      route: '/v1/consent/withdraw', csrfValue: csrf,
    })).status, 200);
    assert.equal((await status(withoutPilot, {
      route: '/v1/account/deletion/start', csrfValue: csrf,
    })).status, 200);

    registry.prepare('INSERT INTO recovery_account_erasure_denials (uid,intent_digest) VALUES (?,?)')
      .run(pilotUid, 'f'.repeat(64));
    assert.equal((await ask(configured)).status, 503, 'independent terminal denial cannot be bypassed');
    sqlite.prepare('UPDATE auth_sessions SET revoked_at_ms = ? WHERE uid = ?')
      .run(Date.now(), pilotUid);
    assert.equal((await ask(configured)).status, 401, 'stale cookie cannot replay pilot attestation');
  } finally { sqlite.close(); registry.close(); }
});

void test('private D1 pilot adapter forwards only scoped session proof and rejects malformed witnesses', async () => {
  const subject = 'kp_adapter_attestation';
  const pilotUid = await syntheticKindeOwner(subject);
  const { sqlite, env } = await fixture(pilotUid);
  const registry = new DatabaseSync(':memory:');
  applyCurrentD1RecoverySchema(registry);
  const recoveryDb = {
    withSession(mode) {
      assert.equal(mode, 'first-primary');
      return { prepare(sql) {
        return { bind(...args) {
          return { async first() { return registry.prepare(sql).get(...args) ?? null; } };
        } };
      } };
    },
  };
  const authorized = {
    ...env, RECOVERY_DB: recoveryDb, API_RATE_LIMITER: { limit: async () => ({ success: true }) }, CF07_PUBLIC_FITNESS_ACCESS: 'enabled',
    CF08_IDENTITY_RECOVERY_FENCE: 'enabled',
    CF06_RECOVERY_GENERATION: '2',
  };
  const path = ORIGIN + PUBLIC_FITNESS_ATTESTATION_PATH;
  const makeProbe = (route = '/v1/sync/commit', options = {}) => new Request(path, {
    method: 'POST', headers: {
      origin: ORIGIN, 'x-original-route': route,
      cookie: '__Host-logbook_session=' + token, 'x-csrf-token': csrf,
      ...options,
    },
  });
  const apiEnv = { API_ORIGIN: ORIGIN, CF07_PUBLIC_FITNESS_ACCESS: 'enabled', AUTH_GATE: {
    fetch: req => gate.fetch(req, authorized),
  } };
  try {
    await enrollSyntheticKindeOwner(new D1(sqlite), subject);
    assert.equal((await apiWorker.fetch(makeProbe(), apiEnv)).status, 503,
      'a sealed independent registry is not a pilot grant');
    registry.exec("UPDATE recovery_control SET mode='open',generation=2 WHERE singleton=1");
    assert.equal((await apiWorker.fetch(makeProbe(), apiEnv)).status, 204);
    const approved = await apiWorker.fetch(makeProbe('/v1/consent/initial'), apiEnv);
    assert.equal(approved.status, 204);
    assert.equal(await approved.text(), '');
    assert.equal(approved.headers.get('cache-control'), 'no-store');
    for (const route of ['/v1/consent/status', '/v1/consent/withdraw',
      '/v1/cloud-key/rights-export', '/v1/account/deletion/start',
      '/v1/sync/commit/status/unknown']) {
      assert.equal((await apiWorker.fetch(makeProbe(route), apiEnv)).status, 404, route);
    }
    const wrongOrigin = new Request(path, { method: 'POST', headers: {
      origin: 'https://other.invalid', 'x-original-route': '/v1/sync/control',
    } });
    assert.equal((await apiWorker.fetch(wrongOrigin, apiEnv)).status, 403);
    assert.equal((await apiWorker.fetch(new Request(path, { method: 'GET' }), apiEnv)).status, 405);
    assert.equal((await apiWorker.fetch(new Request(path + '?forged=1', {
      method: 'POST', headers: { origin: ORIGIN },
    }), apiEnv)).status, 400);
    assert.equal((await apiWorker.fetch(new Request(path, {
      method: 'POST', headers: { origin: ORIGIN }, body: '{}',
    }), apiEnv)).status, 400);
    assert.equal((await apiWorker.fetch(makeProbe('/v1/sync/control', {
      'x-csrf-token': 'wrong',
    }), apiEnv)).status, 403, 'untrusted CSRF must not be rescued by pilot flag');
    assert.equal((await apiWorker.fetch(makeProbe(), {
      API_ORIGIN: ORIGIN, CF07_PUBLIC_FITNESS_ACCESS: 'enabled', AUTH_GATE: { fetch: async () => Response.json({
        uid: pilotUid, authorized: true,
      }) },
    })).status, 503, 'ordinary 200 claims cannot masquerade as 204 attestation');
    assert.equal((await apiWorker.fetch(makeProbe(), {
      API_ORIGIN: ORIGIN, CF07_PUBLIC_FITNESS_ACCESS: 'enabled', AUTH_GATE: { fetch: async () => new Response(null, {
        status: 204, headers: { 'set-cookie': 'forged=true', 'cache-control': 'no-store' },
      }) },
    })).status, 503, 'pilot witness cannot install browser authentication');
    registry.prepare('INSERT INTO recovery_account_erasure_denials (uid,intent_digest) VALUES (?,?)')
      .run(pilotUid, 'e'.repeat(64));
    assert.equal((await apiWorker.fetch(makeProbe(), apiEnv)).status, 503);
    // Rights and session lifecycle still use the ordinary AuthGate route.
    assert.equal((await status(env, {
      route: '/v1/consent/withdraw', csrfValue: csrf,
    })).status, 200);
  } finally { sqlite.close(); registry.close(); }
});

void test('unverified identity keeps only approved rights and lifecycle routes, never fitness or initial consent', async () => {
  const { sqlite, env } = await fixture();
  try {
    const newToken = Buffer.alloc(32, 75).toString('base64url');
    const newCsrf = Buffer.alloc(32, 76).toString('base64url');
    const now = Date.now();
    sqlite.exec("UPDATE auth_principals SET verified_at_ms = NULL, auth_epoch = 2 WHERE uid = 'account-a'");
    sqlite.prepare(`INSERT INTO auth_sessions
      (token_hash,uid,auth_epoch,csrf_hash,issued_at_ms,idle_expires_at_ms,absolute_expires_at_ms)
      VALUES (?,?,?,?,?,?,?)`).run(
      await hashSessionSecret(newToken), 'account-a', 2, await hashSessionSecret(newCsrf),
      now - 1000, now + 60000, now + 3600000,
    );
    env.API_RATE_LIMITER = { limit: async () => ({ success: true }) };
    const identityAllowed = new Set(['/v1/consent/status', '/v1/consent/withdraw',
      '/v1/cloud-key/rights-export', '/v1/rights/scan', '/v1/account/activity',
      '/v1/auth/logout', '/v1/auth/guest-transfer/status', '/v1/account/deletion/start']);
    for (const route of CANDIDATE_API_ROUTE_PATHS) {
      const response = await status(env, { route, cookie: newToken, csrfValue: newCsrf });
      assert.equal(response.status, identityAllowed.has(route) ? 200 : 401, route);
    }
  } finally { sqlite.close(); }
});

void test('valid verified account with current consent receives scoped claims; read needs no CSRF', async () => {
  const { sqlite, env, metrics } = await fixture();
  try {
    const response = await status(env);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), {
      uid: 'account-a',
      authenticated: true,
      emailVerified: true,
      healthConsentRevision: 1,
      fenceEpoch: 1,
      csrfVerified: false,
      rateGatePassed: true,
      sessionHash: await hashSessionSecret(token),
    });
    assert.deepEqual(metrics(), { reads: 1, rateChecks: 1 });
  } finally { sqlite.close(); }
});

void test('mutation requires session-bound CSRF; wrong, malformed, absent and replayed tokens fail', async () => {
  const { sqlite, env } = await fixture();
  try {
    const valid = await status(env, { route: '/v1/sync/commit', csrfValue: csrf });
    assert.equal(valid.status, 200);
    assert.equal((await valid.json()).csrfVerified, true);
    for (const supplied of [undefined, token, 'wrong', csrf + '=', '']) {
      const response = await status(env, { route: '/v1/sync/commit', csrfValue: supplied });
      assert.equal(response.status, 403);
    }
    const outcome = await status(env, { route: '/v1/sync/replica/status', csrfValue: csrf });
    assert.equal(outcome.status, 200);
    assert.equal((await status(env, { route: '/v1/sync/replica/cancel', csrfValue: csrf })).status, 200);
    assert.equal((await status(env, { route: '/v1/sync/replica/cancel', csrfValue: 'wrong' })).status, 403);
    const unverified = await status(env, { route: '/v1/sync/receipt', csrfValue: token });
    assert.equal(unverified.status, 403);
  } finally { sqlite.close(); }
});

void test('document commit status uses the real private AuthGate mutation allowlist and CSRF', async () => {
  const { sqlite, env } = await fixture();
  try {
    const authorized = await status(env, {
      route: '/v1/sync/commit/status', csrfValue: csrf,
    });
    assert.equal(authorized.status, 200);
    assert.equal((await authorized.json()).csrfVerified, true);

    for (const csrfValue of [undefined, '', token, 'wrong']) {
      const response = await status(env, {
        route: '/v1/sync/commit/status', csrfValue,
      });
      assert.equal(response.status, 403);
    }
    const fake = await status(env, { route: '/v1/sync/commit/status/hidden', csrfValue: csrf });
    assert.equal(fake.status, 403);

    sqlite.prepare('UPDATE auth_sessions SET revoked_at_ms = ? WHERE uid = ?')
      .run(Date.now(), 'account-a');
    const revoked = await status(env, {
      route: '/v1/sync/commit/status', csrfValue: csrf,
    });
    assert.equal(revoked.status, 401);
  } finally { sqlite.close(); }
});


void test('rights-only AuthGate accepts a renewed unverified session, never sync or initial consent', async () => {
  const { sqlite, env } = await fixture();
  try {
    const newToken = Buffer.alloc(32, 73).toString('base64url');
    const newCsrf = Buffer.alloc(32, 74).toString('base64url');
    const now = Date.now();
    sqlite.exec("UPDATE auth_principals SET verified_at_ms = NULL, auth_epoch = 2 WHERE uid = 'account-a'");
    sqlite.prepare(`INSERT INTO auth_sessions
      (token_hash,uid,auth_epoch,csrf_hash,issued_at_ms,idle_expires_at_ms,absolute_expires_at_ms)
      VALUES (?,?,?,?,?,?,?)`).run(
      await hashSessionSecret(newToken), 'account-a', 2, await hashSessionSecret(newCsrf),
      now - 1000, now + 60000, now + 3600000,
    );
    // The ordinary fixture's limiter asserts the original session token.
    env.API_RATE_LIMITER = { limit: async () => ({ success: true }) };
    const claim = await status(env, { route: '/v1/cloud-key/rights-export',
      cookie: newToken, csrfValue: newCsrf });
    assert.equal(claim.status, 200);
    const body = await claim.json();
    assert.equal(body.uid, 'account-a');
    assert.equal(body.fenceEpoch, 2);
    assert.equal(body.emailVerified, false);
    assert.equal(body.csrfVerified, true);
    const rightsRead = await status(env, { route: '/v1/rights/scan',
      cookie: newToken, csrfValue: newCsrf });
    assert.equal(rightsRead.status, 200);
    assert.equal((await status(env, { route: '/v1/rights/scan', cookie: newToken })).status, 403);
    assert.equal((await status(env, { route: '/v1/cloud-key/rights-export',
      cookie: newToken })).status, 403);
    assert.equal((await status(env, { route: '/v1/cloud-key/rights-export',
      cookie: newToken, csrfValue: csrf })).status, 403);
    assert.equal((await status(env, { route: '/v1/cloud-key/rights-export',
      csrfValue: csrf })).status, 401);
    for (const route of ['/v1/cloud-key/sync', '/v1/cloud-key/recovery-inspect',
      '/v1/consent/initial', '/v1/consent/reaccept', '/v1/consent/renew', '/v1/sync/read']) {
      assert.equal((await status(env, { route, cookie: newToken,
        csrfValue: newCsrf })).status, 401, route);
    }
  } finally { sqlite.close(); }
});

void test('invalid cookies, duplicate session cookies and unknown routes never produce claims', async () => {
  const { sqlite, env, metrics } = await fixture();
  try {
    for (const input of [
      { cookie: null },
      { cookie: 'not-a-token' },
      { cookie: token + '=' },
      { cookie: token + '; __Host-logbook_session=' + token },
      { route: '/v1/sync/admin' },
      { origin: 'https://evil.example.invalid' },
      { method: 'GET' },
      { originalMethod: 'GET' },
      { url: 'https://other.example.invalid/__internal/authorize' },
      { url: 'https://auth-gate.internal/public' },
      { body: '{}' },
    ]) {
      const response = await status(env, input);
      assert.notEqual(response.status, 200);
      assert.equal('uid' in await response.json(), false);
    }
    assert.equal(metrics().reads, 0);
  } finally { sqlite.close(); }
});

void test('revoked, expired, unverified, disabled, withdrawn, deleted or stale-generation sessions fail closed', async () => {
  const mutations = [
    "UPDATE auth_sessions SET revoked_at_ms = issued_at_ms WHERE uid = 'account-a'",
    "UPDATE auth_sessions SET idle_expires_at_ms = issued_at_ms + 1 WHERE uid = 'account-a'",
    "UPDATE auth_sessions SET absolute_expires_at_ms = issued_at_ms + 1, idle_expires_at_ms = issued_at_ms + 1 WHERE uid = 'account-a'",
    "UPDATE auth_principals SET verified_at_ms = NULL, auth_epoch = auth_epoch + 1 WHERE uid = 'account-a'",
    "UPDATE auth_principals SET status = 'disabled' WHERE uid = 'account-a'",
    "UPDATE auth_principals SET status = 'deleted' WHERE uid = 'account-a'",
    "UPDATE auth_principals SET auth_epoch = auth_epoch + 1 WHERE uid = 'account-a'",
    "UPDATE sync_subjects SET status = 'withdrawn' WHERE uid = 'account-a'",
    "UPDATE sync_subjects SET fence_epoch = fence_epoch + 1 WHERE uid = 'account-a'",
  ];
  for (const sql of mutations) {
    const { sqlite, env } = await fixture();
    try {
      sqlite.exec(sql);
      const response = await status(env, { route: '/v1/sync/read' });
      assert.equal(response.status, 401, sql);
    } finally { sqlite.close(); }
  }
});

void test('gate refuses missing storage/limiter, rate exhaustion and provider errors without returning identity', async () => {
  const { sqlite, env, metrics } = await fixture();
  try {
    const missingDb = await status({ ...env, DB: undefined });
    const missingLimiter = await status({ ...env, API_RATE_LIMITER: undefined });
    assert.equal(missingDb.status, 503);
    assert.equal(missingLimiter.status, 503);
    assert.equal(metrics().reads, 0);
    const denied = await status({
      ...env, API_RATE_LIMITER: { limit: async () => ({ success: false }) },
    });
    assert.equal(denied.status, 429);
    assert.equal(metrics().reads, 0);
    const failure = await status({
      ...env, DB: { withSession: () => { throw Error('synthetic SQL failure'); } },
    });
    assert.equal(failure.status, 503);
    assert.equal('uid' in await failure.json(), false);
  } finally { sqlite.close(); }
});

void test('principal fences prohibit rollback and account resurrection at SQL boundary', async () => {
  const { sqlite } = await fixture();
  try {
    assert.throws(() => sqlite.exec("UPDATE auth_principals SET auth_epoch = 0 WHERE uid = 'account-a'"));
    sqlite.exec("UPDATE auth_principals SET status = 'deleted' WHERE uid = 'account-a'");
    assert.throws(() => sqlite.exec("UPDATE auth_principals SET status = 'active' WHERE uid = 'account-a'"));
  } finally { sqlite.close(); }
});

