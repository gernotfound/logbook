import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { appOrigin, apiAudience, createKindeOAuthFixture as fixture } from './kinde-oauth-flow-fixture.mjs';
import { applyCurrentD1RecoverySchema } from './current-d1-schema.mjs';

function oauthPublicationCookies(response) {
  return response.headers.getSetCookie().filter(cookie =>
    cookie.startsWith('__Host-logbook_oauth_claim=')
    || /^__Host-logbook_oauth_p[1-9][0-9]*=/.test(cookie))
    .map(cookie => cookie.split(';')[0]).join('; ');
}
import { createKindeErasureTargetCodec } from '../../cloudflare/jobs/kinde-erasure-target.mjs';
import { createKindeErasureTargetWriter } from '../../cloudflare/jobs/kinde-erasure-target-store.mjs';
import { confirmKindeManualErasure } from '../../cloudflare/jobs/kinde-manual-erasure-confirmation.mjs';
import { acceptKindeAccountErasure } from '../../cloudflare/jobs/kinde-account-erasure-requests.mjs';

async function manualDeletionFixture(t, { enrollTarget = true } = {}) {
  const f = await fixture();
  t.after(() => f.close());
  const login = await f.start();
  const response = await f.oauth.complete(f.db, f.callback(login));
  assert.equal(response.status, 303);
  const cookie = response.headers.getSetCookie()[0].split(';')[0];
  const { uid } = f.sqlite.prepare('SELECT uid FROM auth_principals').get();
  if (enrollTarget) {
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const writer = createKindeErasureTargetWriter(createKindeErasureTargetCodec({
      issuer: f.config.issuer, keyId: 'synthetic-v1', key,
    }));
    await writer(f.db, { uid, subject: 'kp_verified_test_12345', authEpoch: 1 });
  }
  const recovery = new DatabaseSync(':memory:');
  t.after(() => recovery.close());
  recovery.exec('PRAGMA foreign_keys=ON');
  applyCurrentD1RecoverySchema(recovery);
  const registryDb = {
    withSession(policy) {
      assert.equal(policy, 'first-primary');
      return { prepare(sql) {
        const bind = (...args) => ({
          async first() { return recovery.prepare(sql).get(...args) ?? null; },
          async run() {
            const result = recovery.prepare(sql).run(...args);
            return { success: true, meta: { changes: result.changes } };
          }, bind,
        });
        return bind();
      } };
    },
  };
  const claims = { authenticated: true, csrfVerified: true, rateGatePassed: true, uid,
    fenceEpoch: 1, sessionHash: createHash('sha256').update(cookie.split('=')[1]).digest('hex') };
  const startRequest = new Request(appOrigin + '/api/auth/kinde/deletion/start', {
    method: 'POST', headers: { origin: appOrigin, 'sec-fetch-site': 'same-origin', cookie },
  });
  async function reauthenticate() {
    const started = await f.deletion.start(f.db, startRequest, claims, 2);
    assert.equal(started.status, 303);
    f.sqlite.exec('UPDATE kinde_deletion_oauth_attempts SET issued_at_ms = issued_at_ms - 5000, expires_at_ms = expires_at_ms - 5000');
    const fullCookie = cookie + '; ' + started.headers.getSetCookie()[0].split(';')[0];
    return f.deletionCallback(new URL(started.headers.get('Location')), 'fresh-manual-deletion', fullCookie, true);
  }
  return { ...f, uid, recovery, registryDb, reauthenticate };
}

void test('manual Kinde deletion confirms one fresh owner proof and persists an independent deny before acknowledging', async (t) => {
  const f = await manualDeletionFixture(t);
  f.recovery.exec("UPDATE recovery_control SET mode='open', generation=2");
  f.recovery.prepare("INSERT INTO recovery_owner_fences VALUES (?, 'pending', 0, 1, 0, 1)").run(f.uid);
  const callback = await f.reauthenticate();
  const confirm = request => confirmKindeManualErasure(f.db, f.registryDb, f.deletion.complete, request, 2);
  assert.deepEqual(await confirm(callback), { outcome: 'accepted' });
  assert.equal(f.sqlite.prepare('SELECT status FROM auth_principals WHERE uid=?').get(f.uid).status, 'disabled');
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_intents').get().n, 1);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_requests').get().n, 1);
  assert.equal(f.recovery.prepare('SELECT COUNT(*) AS n FROM recovery_account_erasure_denials WHERE uid=?').get(f.uid).n, 1);
  assert.deepEqual(await confirm(callback), { outcome: 'reauthentication-rejected' });
  assert.equal(f.calls(), 2, 'OAuth code is exchanged only once, without a second login session');
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 1);
});

void test('manual erasure refuses sealed Recovery before consuming one-use OAuth proof', async (t) => {
  const f = await manualDeletionFixture(t);
  const callback = await f.reauthenticate();
  await assert.rejects(confirmKindeManualErasure(f.db, f.registryDb, f.deletion.complete, callback, 2),
    /independent-recovery-fence-unavailable/);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_deletion_oauth_attempts').get().n, 1);
  assert.equal(f.calls(), 1);
  f.recovery.exec("UPDATE recovery_control SET mode='open', generation=2");
  assert.deepEqual(await confirmKindeManualErasure(f.db, f.registryDb, f.deletion.complete, callback, 2),
    { outcome: 'accepted' });
});

void test('manual erasure cannot record an intent across a Recovery generation change or without an encrypted target', async (t) => {
  const f = await manualDeletionFixture(t, { enrollTarget: false });
  f.recovery.exec("UPDATE recovery_control SET mode='open', generation=2");
  const callback = await f.reauthenticate();
  assert.deepEqual(await confirmKindeManualErasure(f.db, f.registryDb, f.deletion.complete, callback, 2),
    { outcome: 'not-recorded' });
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_intents').get().n, 0);

  const second = await f.reauthenticate();
  const changeGeneration = async (...args) => {
    const proof = await f.deletion.complete(...args);
    f.recovery.exec("UPDATE recovery_control SET mode='sealed', generation=3");
    f.recovery.exec("UPDATE recovery_control SET mode='open', generation=4");
    return proof;
  };
  await assert.rejects(confirmKindeManualErasure(f.db, f.registryDb, changeGeneration, second, 2),
    /independent-recovery-fence-unavailable/);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_intents').get().n, 0);
  assert.equal(f.recovery.prepare('SELECT COUNT(*) AS n FROM recovery_account_erasure_denials').get().n, 0);
});

void test('manual deletion keeps a durable decision after independent-deny failure and resumes only with exact proof', async (t) => {
  const f = await manualDeletionFixture(t);
  f.recovery.exec("UPDATE recovery_control SET mode='open', generation=2");
  const callback = await f.reauthenticate();
  const unavailableRecovery = {
    withSession(policy) {
      const primary = f.registryDb.withSession(policy);
      return { prepare(sql) {
        if (sql.includes('INSERT INTO recovery_account_erasure_denials')) {
          return { bind() { return { async run() { throw new Error('synthetic recovery write failure'); } }; } };
        }
        return primary.prepare(sql);
      } };
    },
  };
  assert.deepEqual(await confirmKindeManualErasure(f.db, unavailableRecovery, f.deletion.complete, callback, 2),
    { outcome: 'pending' });
  assert.equal(f.sqlite.prepare('SELECT status FROM auth_principals WHERE uid=?').get(f.uid).status, 'active');
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_requests').get().n, 0);
  const row = f.sqlite.prepare('SELECT * FROM kinde_account_erasure_intents WHERE uid=?').get(f.uid);
  assert.ok(row);
  const intent = { uid: row.uid, authEpoch: row.auth_epoch, receiptHash: row.receipt_hash,
    authenticatedAtMs: row.reauthenticated_at_ms, confirmedAtMs: row.confirmed_at_ms };
  assert.equal(await acceptKindeAccountErasure(f.db, f.registryDb, intent, 2), true);
  assert.equal(f.recovery.prepare('SELECT COUNT(*) AS n FROM recovery_account_erasure_denials WHERE uid=?').get(f.uid).n, 1);
  assert.equal(f.sqlite.prepare('SELECT status FROM auth_principals WHERE uid=?').get(f.uid).status, 'disabled');
  assert.deepEqual(await confirmKindeManualErasure(f.db, f.registryDb, f.deletion.complete, callback, 2),
    { outcome: 'reauthentication-rejected' });
});

void test('manual deletion pauses before OAuth consumption without an external recovery pin', async (t) => {
  const f = await manualDeletionFixture(t);
  f.recovery.exec("UPDATE recovery_control SET mode='open', generation=2");
  const callback = await f.reauthenticate();
  for (const pin of [undefined, null, '2', 0, 3]) {
    await assert.rejects(confirmKindeManualErasure(f.db, f.registryDb, f.deletion.complete, callback, pin));
  }
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_deletion_oauth_attempts').get().n, 1);
  assert.equal(f.calls(), 1);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_intents').get().n, 0);
});

void test('deletion OAuth forces new authentication and yields one owner-bound proof without a new app session', async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const login = await f.start();
  const issued = await f.oauth.complete(f.db, f.callback(login));
  assert.equal(issued.status, 303);
  const cookie = issued.headers.getSetCookie()[0].split(';')[0];
  const sessionHash = createHash('sha256').update(cookie.split('=')[1]).digest('hex');
  const { uid } = f.sqlite.prepare('SELECT uid FROM auth_principals').get();
  const claims = {
    authenticated: true, csrfVerified: true, rateGatePassed: true, uid, fenceEpoch: 1, sessionHash,
  };
  const deletionStart = new Request(appOrigin + '/api/auth/kinde/deletion/start', {
    method: 'POST', headers: { origin: appOrigin, 'sec-fetch-site': 'same-origin', cookie },
  });
  assert.equal((await f.deletion.start(f.db, deletionStart, { ...claims, csrfVerified: false }, 2)).status, 403);
  assert.equal((await f.deletion.start(f.db, deletionStart, { ...claims, sessionHash: 'f'.repeat(64) }, 2)).status, 403);
  const first = await f.deletion.start(f.db, deletionStart, claims, 2);
  assert.equal(first.status, 303);
  const auth = new URL(first.headers.get('Location'));
  const [deletionCookie] = first.headers.getSetCookie();
  assert.match(deletionCookie, /^__Host-logbook_delete_oauth=/);
  const receiptCookie = first.headers.getSetCookie()[1];
  assert.match(receiptCookie, /^__Host-logbook_delete_receipt=/);
  assert.match(receiptCookie, /HttpOnly; SameSite=Lax; Max-Age=3888000/);
  assert.equal(receiptCookie.split(';')[0].split('=')[1], deletionCookie.split(';')[0].split('=')[1]);
  assert.equal(auth.searchParams.get('max_age'), '0');
  assert.equal(auth.searchParams.get('prompt'), 'login');
  assert.equal(auth.searchParams.get('redirect_uri'), appOrigin + '/api/auth/kinde/deletion/callback');
  const saved = f.sqlite.prepare('SELECT * FROM kinde_deletion_oauth_attempts').get();
  assert.equal(saved.state_hash, createHash('sha256')
    .update('TheLogBook:CF08:deletion-oauth-state:v1:2:' + auth.searchParams.get('state')).digest('hex'));
  assert.equal(auth.searchParams.get('code_challenge'),
    createHash('sha256').update(saved.code_verifier).digest('base64url'));
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 0);
  const wrongBrowser = f.deletionCallback(auth, 'wrong-browser', cookie, true);
  assert.equal(await f.deletion.complete(f.db, wrongBrowser, 2), null);
  assert.equal(f.calls(), 1);

  const cookies = cookie + '; ' + deletionCookie.split(';')[0];
  const oldSso = f.deletionCallback(auth, 'stale-sso', cookies, false);
  assert.equal(await f.deletion.complete(f.db, oldSso, 2), null);
  assert.equal(f.calls(), 2);
  assert.equal(await f.deletion.complete(f.db, oldSso, 2), null);
  assert.equal(f.calls(), 2);

  const second = await f.deletion.start(f.db, deletionStart, claims, 2);
  assert.equal(second.status, 303);
  const secondCookies = cookie + '; ' + second.headers.getSetCookie()[0].split(';')[0];
  // Make room for the synthetic user's reauthentication without sleeping.
  f.sqlite.exec('UPDATE kinde_deletion_oauth_attempts SET issued_at_ms = issued_at_ms - 5000, expires_at_ms = expires_at_ms - 5000');
  const reauthenticated = f.deletionCallback(new URL(second.headers.get('Location')), 'fresh-reauth', secondCookies, true);
  const candidates = await Promise.all([
    f.deletion.complete(f.db, reauthenticated, 2), f.deletion.complete(f.db, reauthenticated, 2),
  ]);
  assert.equal(candidates.filter(Boolean).length, 1);
  const proof = candidates.find(Boolean);
  assert.ok(Number.isSafeInteger(proof.authenticatedAtMs));
  assert.deepEqual(proof, { uid, authEpoch: 1, authenticatedAtMs: proof.authenticatedAtMs,
    sessionHash, receiptHash: createHash('sha256')
      .update(second.headers.getSetCookie()[1].split(';')[0].split('=')[1]).digest('hex') });
  assert.equal(f.calls(), 3);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 1);
});

void test('deletion OAuth fails closed when Kinde cannot attest authentication time', async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const login = await f.start();
  const issued = await f.oauth.complete(f.db, f.callback(login));
  const cookie = issued.headers.getSetCookie()[0].split(';')[0];
  const sessionHash = createHash('sha256').update(cookie.split('=')[1]).digest('hex');
  const { uid } = f.sqlite.prepare('SELECT uid FROM auth_principals').get();
  const claims = {
    authenticated: true, csrfVerified: true, rateGatePassed: true, uid, fenceEpoch: 1, sessionHash,
  };
  const request = new Request(appOrigin + '/api/auth/kinde/deletion/start', {
    method: 'POST', headers: { origin: appOrigin, 'sec-fetch-site': 'same-origin', cookie },
  });
  const supported = { issuer: f.config.issuer, acr_values_supported: ['mfa'], claims_supported: ['auth_time'] };
  for (const discovery of [
    { issuer: f.config.issuer, claims_supported: ['auth_time'] },
    { issuer: f.config.issuer, claims_supported: ['acr', 'auth_time'] },
    { issuer: f.config.issuer, claims_supported: ['amr', 'auth_time'] },
    { ...supported, issuer: 'https://foreign.invalid' },
    { ...supported, claims_supported: [] },
  ]) {
    f.setDiscovery(discovery);
    const rejected = await f.deletion.start(f.db, request, claims, 2);
    assert.equal(rejected.status, 503);
    assert.equal(rejected.headers.has('Location'), false);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_deletion_oauth_attempts').get().n, 0);
  }
  f.setDiscovery(supported);
  const valid = await f.deletion.start(f.db, request, claims, 2);
  assert.equal(valid.status, 303);
  f.setDiscovery({ issuer: f.config.issuer, claims_supported: ['auth_time'] });
  const callback = f.deletionCallback(new URL(valid.headers.get('Location')), 'unsupported-discovery',
    cookie + '; ' + valid.headers.getSetCookie()[0].split(';')[0], true);
  assert.equal(await f.deletion.complete(f.db, callback, 2), null);
  assert.equal(f.calls(), 1, 'only the ordinary login exchanged a code');
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_deletion_oauth_attempts').get().n, 0);
});

void test('deletion OAuth accepts Free-plan discovery with auth assurance but no MFA/PHR advertisement', async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const login = await f.start();
  const issued = await f.oauth.complete(f.db, f.callback(login));
  const cookie = issued.headers.getSetCookie()[0].split(';')[0];
  const sessionHash = createHash('sha256').update(cookie.split('=')[1]).digest('hex');
  const { uid } = f.sqlite.prepare('SELECT uid FROM auth_principals').get();
  const request = new Request(appOrigin + '/api/auth/kinde/deletion/start', {
    method: 'POST', headers: { origin: appOrigin, 'sec-fetch-site': 'same-origin', cookie },
  });
  const claims = {
    authenticated: true, csrfVerified: true, rateGatePassed: true, uid, fenceEpoch: 1, sessionHash,
  };
  f.setDiscovery({ issuer: f.config.issuer, claims_supported: ['acr', 'amr', 'auth_time'] });
  const start = await f.deletion.start(f.db, request, claims, 2);
  assert.equal(start.status, 303);
  const auth = new URL(start.headers.get('Location'));
  assert.equal(auth.searchParams.get('prompt'), 'login');
  assert.equal(auth.searchParams.get('max_age'), '0');
  f.sqlite.exec('UPDATE kinde_deletion_oauth_attempts SET issued_at_ms = issued_at_ms - 5000, expires_at_ms = expires_at_ms - 5000');
  const boundCookies = cookie + '; ' + start.headers.getSetCookie()[0].split(';')[0];
  const proof = await f.deletion.complete(f.db,
    f.deletionCallback(auth, 'free-plan-fresh-reauth', boundCookies, true), 2);
  assert.ok(proof);
  assert.equal(proof.uid, uid);
  assert.equal(proof.sessionHash, sessionHash);
  assert.equal(f.calls(), 2);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 1);
});

void test('Kinde server flow stores hashed state/browser and verifies SHA-256 PKCE challenge', async () => {
  const f = await fixture();
  try {
    const a = await f.start();
    const saved = f.sqlite.prepare('SELECT * FROM auth_oauth_attempts').get();
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 1);
    assert.equal(saved.state_hash, createHash('sha256').update(a.state).digest('hex'));
    assert.notEqual(saved.browser_hash, a.cookie.split('=')[1]);
    assert.equal(saved.browser_hash, createHash('sha256').update(a.cookie.split('=')[1]).digest('hex'));
    assert.equal(saved.nonce, a.nonce);
    assert.equal(a.auth.searchParams.get('code_challenge'),
      createHash('sha256').update(saved.code_verifier).digest('base64url'));
    assert.equal(a.cookie.startsWith('__Host-logbook_oauth='), true);
  } finally { f.close(); }
});

void test('signed and verified callback mints one owner and one session; replay cannot mint again', async () => {
  const f = await fixture();
  try {
    const a = await f.start();
    const request = f.callback(a);
    const response = await f.oauth.complete(f.db, request);
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('Location'), appOrigin + '/');
    assert.equal(response.headers.get('Referrer-Policy'), 'no-referrer');
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(response.body, null);
    const cookies = response.headers.getSetCookie();
    assert.equal(cookies.length, 2);
    assert.match(cookies[0], /^__Host-logbook_session=[A-Za-z0-9_-]{43}; Path=\/; Secure; HttpOnly; SameSite=Lax/);
    assert.match(cookies[1], /^__Host-logbook_csrf=[A-Za-z0-9_-]{43}; Path=\/; Secure; SameSite=Lax/);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 0);
    assert.equal((await f.oauth.complete(f.db, request)).status, 400);
    assert.equal(f.calls(), 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 1);
  } finally { f.close(); }
});

void test('concurrent callbacks for the same OAuth state exchange the code and issue a session at most once', async () => {
  const f = await fixture();
  try {
    const attempt = await f.start();
    const callback = f.callback(attempt, 'raced-code');
    const responses = await Promise.all([
      f.oauth.complete(f.db, callback),
      f.oauth.complete(f.db, callback),
      f.oauth.complete(f.db, callback),
    ]);
    assert.deepEqual(responses.map(response => response.status).sort(), [303, 400, 400]);
    assert.equal(responses.filter(response => response.headers.getSetCookie().length === 2).length, 1);
    assert.equal(f.calls(), 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 1);
  } finally { f.close(); }
});

void test('one-use callback accepts provider-configurable access TTL, preserves D1 replay and expiry gates', async () => {
  const f = await fixture();
  try {
    f.setAccessLifetime(24 * 60 * 60);
    const attempt = await f.start();
    const callback = f.callback(attempt, 'synthetic.code-with-dot');
    const completed = await f.oauth.complete(f.db, callback);
    assert.equal(completed.status, 303);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 1);
    assert.equal(f.calls(), 1);
    assert.equal((await f.oauth.complete(f.db, callback)).status, 400);
    assert.equal(f.calls(), 1);

    for (const lifetime of [24 * 60 * 60 + 1, 3 * 24 * 60 * 60]) {
      f.setAccessLifetime(lifetime);
      const login = await f.start(attempt.cookie);
      const request = f.callback(login, 'synthetic-code-ttl-' + lifetime);
      const result = await f.oauth.complete(f.db, request);
      assert.equal(result.status, 303);
      assert.equal(result.headers.getSetCookie().length, 2);
      assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 1);
      assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 0);
      assert.equal((await f.oauth.complete(f.db, request)).status, 400);
    }
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 3);

    // One-second validity: exp is at or before now, yet still greater than iat.
    f.setAccessLifetime(1);
    const expired = await f.start(attempt.cookie);
    const denied = await f.oauth.complete(f.db, f.callback(expired, 'synthetic-code-expired'));
    assert.equal(denied.status, 503);
    assert.deepEqual(await denied.json(), {
      error: 'authentication-unavailable', phase: 'access-token-expired',
    });
    assert.equal(denied.headers.getSetCookie().length, 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 3);
  } finally { f.close(); }
});

void test('real-shaped wrong API audience rejects login after one-use PKCE state, without cookies or principal', async () => {
  const f = await fixture();
  try {
    f.setAccessAudience(['another-authorized-api']);
    const a = await f.start();
    const request = f.callback(a, 'wrong-api-audience');
    const denied = await f.oauth.complete(f.db, request);
    assert.equal(denied.status, 503);
    assert.deepEqual(await denied.json(), {
      error: 'authentication-unavailable', phase: 'access-token-audience',
    });
    assert.equal(denied.headers.get('Cache-Control'), 'no-store');
    assert.equal(denied.headers.has('Set-Cookie'), false);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 0);
    assert.equal((await f.oauth.complete(f.db, request)).status, 400);

    f.setAccessAudience([apiAudience, 'another-api']);
    const b = await f.start(a.cookie);
    const result = await f.oauth.complete(f.db, f.callback(b, 'multi-audience-valid'));
    assert.equal(result.status, 303);
    assert.equal(result.headers.getSetCookie().length, 2);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 1);
  } finally { f.close(); }
});

void test('Kinde machine grant array cannot mint a user session even when JWT is correctly signed', async () => {
  const f = await fixture();
  try {
    f.setAccessGrantType(['client_credentials']);
    const a = await f.start();
    const denied = await f.oauth.complete(f.db, f.callback(a, 'm2m-denied'));
    assert.equal(denied.status, 503);
    assert.deepEqual(await denied.json(), {
      error: 'authentication-unavailable', phase: 'access-token-grant',
    });
    assert.equal(denied.headers.has('Set-Cookie'), false);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 0);
  } finally { f.close(); }
});

void test('signed wrong ID audience stays rejected after D1 state consumption with no login', async () => {
  const f = await fixture();
  try {
    f.setIdAudience('unrelated-application');
    const a = await f.start();
    const request = f.callback(a, 'synthetic-code-audience');
    const response = await f.oauth.complete(f.db, request);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      error: 'authentication-unavailable', phase: 'id-token-audience',
    });
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(response.headers.has('Set-Cookie'), false);
    assert.equal(f.calls(), 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 0);
    assert.equal((await f.oauth.complete(f.db, request)).status, 400);
  } finally { f.close(); }
});

void test('hosted Kinde callback with scope completes a session without weakening state and scope validation', async () => {
  const f = await fixture();
  try {
    const attempt = await f.start();
    const invalid = [
      'openid email', 'openid profile', 'email profile',
      'openid email profile offline', 'openid email email',
      'openid  email profile', 'openid email profile ',
      'Openid email profile', '',
    ];
    for (const scope of invalid) {
      const response = await f.oauth.complete(f.db, f.callback(attempt, 'synthetic.code-with-dot', attempt.cookie, scope));
      assert.equal(response.status, 400, JSON.stringify(scope));
      assert.equal(f.calls(), 0);
      assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 1);
      assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 0);
    }
    const duplicate = f.callback(attempt, 'synthetic.code-with-dot');
    assert.equal((await f.oauth.complete(f.db, new Request(
      duplicate.url + '&scope=openid%20email%20profile', { headers: { cookie: attempt.cookie } },
    ))).status, 400);
    const unknown = f.callback(attempt, 'synthetic.code-with-dot');
    assert.equal((await f.oauth.complete(f.db, new Request(
      unknown.url + '&unexpected=1', { headers: { cookie: attempt.cookie } },
    ))).status, 400);
    assert.equal(f.calls(), 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 1);

    // OAuth scope ordering is immaterial. The authorization code and its
    // one-use browser binding must still pass verified token exchange.
    const completed = await f.oauth.complete(f.db, f.callback(
      attempt, 'synthetic.code-with-dot', attempt.cookie, 'profile openid email',
    ));
    assert.equal(completed.status, 303);
    assert.equal(f.calls(), 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 1);
    assert.equal((await f.oauth.complete(f.db, f.callback(attempt))).status, 400);
    assert.equal(f.calls(), 1);

    // A provider that omits the optional scope stays supported.
    const another = await f.start(attempt.cookie);
    assert.equal((await f.oauth.complete(f.db, f.callback(
      another, 'synthetic-code-without-scope', another.cookie, null,
    ))).status, 303);
    assert.equal(f.calls(), 2);
  } finally { f.close(); }
});

void test('state binding denies different browser without burning the legitimate attempt', async () => {
  const f = await fixture();
  try {
    const a = await f.start();
    const wrong = '__Host-logbook_oauth=' + Buffer.alloc(32, 9).toString('base64url');
    assert.equal((await f.oauth.complete(f.db, f.callback(a, 'good-code', wrong))).status, 400);
    assert.equal((await f.oauth.complete(f.db, f.callback(a, 'good-code', ''))).status, 400);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 1);
    assert.equal(f.calls(), 0);
    assert.equal((await f.oauth.complete(f.db, f.callback(a))).status, 303);
  } finally { f.close(); }
});

void test('parallel tabs reuse browser binding without sharing OAuth state or verifier', async () => {
  const f = await fixture();
  try {
    const a = await f.start();
    const b = await f.start(a.cookie);
    assert.equal(a.cookie, b.cookie);
    assert.notEqual(a.state, b.state);
    assert.notEqual(a.nonce, b.nonce);
    const issued = f.sqlite.prepare('SELECT start_seq FROM auth_oauth_attempts ORDER BY start_seq').all();
    assert.equal(issued.length, 2);
    assert.equal(issued[1].start_seq > issued[0].start_seq, true,
      'a later tab must receive a strictly newer start sequence');
    assert.equal((await f.oauth.complete(f.db, f.callback(b, 'code-b'))).status, 303);
    const late = await f.oauth.complete(f.db, f.callback(a, 'code-a'));
    assert.equal(late.status, 303);
    assert.deepEqual(late.headers.getSetCookie(), []);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions WHERE revoked_at_ms IS NULL').get().n, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 1);
  } finally { f.close(); }
});

void test('a newer OAuth attempt still replaces the session published by an earlier login', async () => {
  const f = await fixture();
  try {
    const first = await f.start();
    const published = await f.oauth.complete(f.db, f.callback(first, 'code-first'));
    assert.equal(published.status, 303);
    const second = await f.start(first.cookie);
    const replaced = await f.oauth.complete(f.db, f.callback(second, 'code-second'));
    assert.equal(replaced.status, 303);
    assert.equal(replaced.headers.getSetCookie().length, 2);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions WHERE revoked_at_ms IS NULL').get().n, 1);
  } finally { f.close(); }
});

void test('a late older OAuth callback cannot replace the session already published by a newer tab', async () => {
  const f = await fixture();
  try {
    const older = await f.start();
    const newer = await f.start(older.cookie);
    const published = await f.oauth.complete(f.db, f.callback(newer, 'code-newer'));
    assert.equal(published.status, 303);
    const valid = published.headers.getSetCookie().map(cookie => cookie.split(';')[0]);
    assert.equal(valid.length, 2);
    const late = await f.oauth.completeCallback(f.db, f.callback(older, 'code-older'));
    assert.equal(late.status, 303);
    assert.equal(late.headers.getSetCookie().some(cookie => cookie.startsWith('__Host-logbook_session=')
      || cookie.startsWith('__Host-logbook_csrf=')), false);
    const lateClaim = late.headers.getSetCookie().find(cookie => cookie.startsWith('__Host-logbook_oauth_claim='));
    if (lateClaim) {
      const refused = await f.oauth.claimSession(f.db, new Request(appOrigin + '/api/auth/session', {
        method: 'POST', headers: { cookie: older.cookie + '; ' + lateClaim.split(';')[0] + '; ' + valid.join('; ') },
      }));
      assert.equal(refused, null);
    }
    const live = f.sqlite.prepare('SELECT token_hash FROM auth_sessions WHERE revoked_at_ms IS NULL').all();
    assert.equal(live.length, 1);
    assert.equal(live[0].token_hash, createHash('sha256').update(valid[0].split('=')[1]).digest('hex'));
  } finally { f.close(); }
});

void test('a delayed older callback claim cannot overwrite a session already claimed by a newer tab', async () => {
  const f = await fixture();
  try {
    const older = await f.start();
    const newer = await f.start(older.cookie);
    const olderCallback = await f.oauth.completeCallback(f.db, f.callback(older, 'code-older'));
    assert.equal(olderCallback.status, 303);
    const olderClaim = olderCallback.headers.getSetCookie().find(cookie => cookie.startsWith('__Host-logbook_oauth_claim='));
    assert.ok(olderClaim);
    const newerCallback = await f.oauth.completeCallback(f.db, f.callback(newer, 'code-newer'));
    assert.equal(newerCallback.status, 303);
    const newerClaim = newerCallback.headers.getSetCookie().find(cookie => cookie.startsWith('__Host-logbook_oauth_claim='));
    assert.ok(newerClaim);
    const claimed = await f.oauth.claimSession(f.db, new Request(appOrigin + '/api/auth/session', {
      method: 'POST', headers: { cookie: newer.cookie + '; ' + newerClaim.split(';')[0] },
    }));
    assert.equal(claimed?.length, 2);
    const delayed = await f.oauth.claimSession(f.db, new Request(appOrigin + '/api/auth/session', {
      method: 'POST', headers: {
        cookie: older.cookie + '; ' + olderClaim.split(';')[0] + '; ' + claimed.map(cookie => cookie.split(';')[0]).join('; '),
      },
    }));
    assert.equal(delayed, null);
    const live = f.sqlite.prepare('SELECT token_hash FROM auth_sessions WHERE revoked_at_ms IS NULL').all();
    assert.equal(live.length, 1);
    assert.equal(live[0].token_hash, createHash('sha256').update(claimed[0].split(';')[0].split('=')[1]).digest('hex'));
  } finally { f.close(); }
});

void test('concurrent claims of the same publication both receive the session cookies', async () => {
  const f = await fixture();
  try {
    const login = await f.start();
    const callback = await f.oauth.completeCallback(f.db, f.callback(login, 'code-concurrent-claim'));
    assert.equal(callback.status, 303);
    const claim = callback.headers.getSetCookie().find(cookie => cookie.startsWith('__Host-logbook_oauth_claim='));
    assert.ok(claim);
    const request = () => new Request(appOrigin + '/api/auth/session', {
      method: 'POST', headers: { cookie: login.cookie + '; ' + claim.split(';')[0] },
    });
    const [first, second] = await Promise.all([
      f.oauth.claimSession(f.db, request()),
      f.oauth.claimSession(f.db, request()),
    ]);
    assert.equal(first?.length, 2);
    assert.deepEqual(second, first);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions WHERE revoked_at_ms IS NULL').get().n, 1);
  } finally { f.close(); }
});

void test('a leftover revoked session cookie cannot block reclaiming the current publication', async () => {
  const f = await fixture();
  try {
    const first = await f.start();
    const published = await f.oauth.complete(f.db, f.callback(first, 'code-first-live'));
    assert.equal(published.status, 303);
    const leftover = published.headers.getSetCookie().map(cookie => cookie.split(';')[0]).join('; ');
    f.sqlite.prepare('UPDATE auth_sessions SET revoked_at_ms = issued_at_ms, superseded_by_login = 1').run();
    const next = await f.start(first.cookie);
    const callback = await f.oauth.completeCallback(f.db, f.callback(next, 'code-after-revoke'));
    assert.equal(callback.status, 303);
    const claim = callback.headers.getSetCookie().find(cookie => cookie.startsWith('__Host-logbook_oauth_claim='));
    assert.ok(claim);
    const claimed = await f.oauth.claimSession(f.db, new Request(appOrigin + '/api/auth/session', {
      method: 'POST', headers: { cookie: leftover + '; ' + next.cookie + '; ' + claim.split(';')[0] },
    }));
    assert.equal(claimed?.length, 2);
    const live = f.sqlite.prepare('SELECT token_hash FROM auth_sessions WHERE revoked_at_ms IS NULL').all();
    assert.equal(live.length, 1);
    assert.equal(live[0].token_hash, createHash('sha256').update(claimed[0].split(';')[0].split('=')[1]).digest('hex'));
  } finally { f.close(); }
});

void test('a delayed older claim cookie cannot hide the session of a newer publication', async () => {
  const f = await fixture();
  try {
    const older = await f.start();
    const newer = await f.start(older.cookie);
    const olderCallback = await f.oauth.completeCallback(f.db, f.callback(older, 'code-older-delay'));
    assert.equal(olderCallback.status, 303);
    const olderClaim = olderCallback.headers.getSetCookie().find(cookie => cookie.startsWith('__Host-logbook_oauth_claim='));
    assert.ok(olderClaim);
    const newerCallback = await f.oauth.completeCallback(f.db, f.callback(newer, 'code-newer-delay'));
    assert.equal(newerCallback.status, 303);
    const newerPublication = newerCallback.headers.getSetCookie()
      .find(cookie => /^__Host-logbook_oauth_p[1-9][0-9]*=/.test(cookie));
    assert.ok(newerPublication);
    const claimed = await f.oauth.claimSession(f.db, new Request(appOrigin + '/api/auth/session', {
      method: 'POST', headers: {
        cookie: newer.cookie + '; ' + olderClaim.split(';')[0] + '; ' + newerPublication.split(';')[0],
      },
    }));
    assert.equal(claimed?.length, 2);
    const live = f.sqlite.prepare('SELECT token_hash FROM auth_sessions WHERE revoked_at_ms IS NULL').all();
    assert.equal(live.length, 1);
    assert.equal(live[0].token_hash, createHash('sha256').update(claimed[0].split(';')[0].split('=')[1]).digest('hex'));
  } finally { f.close(); }
});

void test('a lost claim response can reclaim the current publication', async () => {
  const f = await fixture();
  try {
    const older = await f.start();
    const newer = await f.start(older.cookie);
    const olderCallback = await f.oauth.completeCallback(f.db, f.callback(older, 'code-older-lost'));
    assert.equal(olderCallback.status, 303);
    const olderClaim = olderCallback.headers.getSetCookie().find(cookie => cookie.startsWith('__Host-logbook_oauth_claim='));
    assert.ok(olderClaim);
    const newerCallback = await f.oauth.completeCallback(f.db, f.callback(newer, 'code-newer-lost'));
    assert.equal(newerCallback.status, 303);
    const request = () => new Request(appOrigin + '/api/auth/session', {
      method: 'POST', headers: {
        cookie: newer.cookie + '; ' + olderClaim.split(';')[0] + '; '
          + oauthPublicationCookies(newerCallback).split('; ').filter(cookie =>
            cookie.startsWith('__Host-logbook_oauth_p')).join('; '),
      },
    });
    const first = await f.oauth.claimSession(f.db, request());
    assert.equal(first?.length, 2);
    // The browser never applied the first Set-Cookie, so the retry still
    // presents the delayed older claim and must recover the current login.
    const retry = await f.oauth.claimSession(f.db, request());
    assert.deepEqual(retry, first);
    const live = f.sqlite.prepare('SELECT token_hash FROM auth_sessions WHERE revoked_at_ms IS NULL').all();
    assert.equal(live.length, 1);
    assert.equal(live[0].token_hash, createHash('sha256').update(retry[0].split(';')[0].split('=')[1]).digest('hex'));
  } finally { f.close(); }
});

void test('a delayed current claim returns the live publication session', async () => {
  const f = await fixture();
  try {
    const older = await f.start();
    const newer = await f.start(older.cookie);
    const olderCallback = await f.oauth.completeCallback(f.db, f.callback(older, 'code-older-revoked'));
    assert.equal(olderCallback.status, 303);
    const olderClaim = olderCallback.headers.getSetCookie().find(cookie => cookie.startsWith('__Host-logbook_oauth_claim='));
    assert.ok(olderClaim);
    const newerCallback = await f.oauth.completeCallback(f.db, f.callback(newer, 'code-newer-revoked'));
    assert.equal(newerCallback.status, 303);
    const newerClaim = newerCallback.headers.getSetCookie().find(cookie => cookie.startsWith('__Host-logbook_oauth_claim='));
    assert.ok(newerClaim);
    const claimed = await f.oauth.claimSession(f.db, new Request(appOrigin + '/api/auth/session', {
      method: 'POST', headers: {
        cookie: newer.cookie + '; ' + olderClaim.split(';')[0] + '; '
          + oauthPublicationCookies(newerCallback).split('; ').filter(cookie =>
            cookie.startsWith('__Host-logbook_oauth_p')).join('; '),
      },
    }));
    assert.equal(claimed?.length, 2);
    const delayed = await f.oauth.claimSession(f.db, new Request(appOrigin + '/api/auth/session', {
      method: 'POST', headers: {
        cookie: newer.cookie + '; ' + newerClaim.split(';')[0] + '; '
          + claimed.map(cookie => cookie.split(';')[0]).join('; '),
      },
    }));
    assert.deepEqual(delayed, claimed);
    const live = f.sqlite.prepare('SELECT token_hash FROM auth_sessions WHERE revoked_at_ms IS NULL').all();
    assert.equal(live.length, 1);
    assert.equal(live[0].token_hash, createHash('sha256').update(claimed[0].split(';')[0].split('=')[1]).digest('hex'));
  } finally { f.close(); }
});

void test('concurrent claims after a delayed older cookie both receive the current session', async () => {
  const f = await fixture();
  try {
    const older = await f.start();
    const newer = await f.start(older.cookie);
    const olderCallback = await f.oauth.completeCallback(f.db, f.callback(older, 'code-older-race'));
    assert.equal(olderCallback.status, 303);
    const olderClaim = olderCallback.headers.getSetCookie().find(cookie => cookie.startsWith('__Host-logbook_oauth_claim='));
    assert.ok(olderClaim);
    const newerCallback = await f.oauth.completeCallback(f.db, f.callback(newer, 'code-newer-race'));
    assert.equal(newerCallback.status, 303);
    const request = () => new Request(appOrigin + '/api/auth/session', {
      method: 'POST', headers: {
        cookie: newer.cookie + '; ' + olderClaim.split(';')[0] + '; '
          + oauthPublicationCookies(newerCallback).split('; ').filter(cookie =>
            cookie.startsWith('__Host-logbook_oauth_p')).join('; '),
      },
    });
    const [first, second] = await Promise.all([
      f.oauth.claimSession(f.db, request()),
      f.oauth.claimSession(f.db, request()),
    ]);
    assert.equal(first?.length, 2);
    assert.deepEqual(second, first);
    const live = f.sqlite.prepare('SELECT token_hash FROM auth_sessions WHERE revoked_at_ms IS NULL').all();
    assert.equal(live.length, 1);
    assert.equal(live[0].token_hash, createHash('sha256').update(first[0].split(';')[0].split('=')[1]).digest('hex'));
  } finally { f.close(); }
});

void test('expired state, OAuth denial and duplicate query parameters cannot issue sessions', async () => {
  const f = await fixture();
  try {
    const a = await f.start();
    f.sqlite.exec('UPDATE auth_oauth_attempts SET issued_at_ms = 1, expires_at_ms = 2');
    assert.equal((await f.oauth.complete(f.db, f.callback(a))).status, 400);
    const b = await f.start(a.cookie);
    const denied = new Request(appOrigin + '/api/auth/kinde/callback?state=' + b.state +
      '&error=access_denied', { headers: { cookie: b.cookie } });
    assert.equal((await f.oauth.complete(f.db, denied)).status, 401);
    assert.equal((await f.oauth.complete(f.db, f.callback(b))).status, 400);
    const c = await f.start(b.cookie);
    const bad = f.callback(c);
    assert.equal((await f.oauth.complete(f.db, new Request(bad.url + '&state=' + c.state,
      { headers: { cookie: c.cookie } }))).status, 400);
    assert.equal((await f.oauth.complete(f.db, f.callback(c))).status, 303);
    assert.equal(f.calls(), 1);
  } finally { f.close(); }
});
