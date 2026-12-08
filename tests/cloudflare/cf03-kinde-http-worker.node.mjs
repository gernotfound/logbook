import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import frontend from '../../cloudflare/auth-proxy.mjs';
import { issueVerifiedSession } from '../../cloudflare/auth/session-issuer.mjs';
import { deriveKindeOwnerId } from '../../cloudflare/auth/kinde-owner-id.mjs';
import { routeCandidateFirstPartyApi } from '../../cloudflare/first-party-api-candidate.mjs';
import { candidateApiRoutePolicy } from '../../cloudflare/api-route-policy.mjs';
import { fixture, ORIGIN, ISSUER, SESSION, START, CALLBACK, LOGOUT, cloudCall, acceptance } from './kinde-http-worker-fixture.mjs';

const DELETION_START = '/api/auth/kinde/deletion/start';
const DELETION_CALLBACK = '/api/auth/kinde/deletion/callback';
const DELETION_STATUS = '/api/auth/kinde/deletion/status';

async function beginManualDeletion(f, login) {
  const started = await f.handler(f.post(DELETION_START, login.cookie, login.csrf), f.env);
  assert.equal(started.status, 303);
  const authorize = new URL(started.headers.get('Location'));
  assert.equal(authorize.searchParams.get('max_age'), '0');
  assert.equal(authorize.searchParams.get('prompt'), 'login');
  assert.equal(authorize.searchParams.get('redirect_uri'), ORIGIN + DELETION_CALLBACK);
  const cookies = started.headers.getSetCookie();
  assert.equal(cookies.length, 2);
  assert.match(cookies[1], /^__Host-logbook_delete_receipt=/);
  return { authorize, browserCookie: cookies[0].split(';')[0],
    receiptCookie: cookies[1].split(';')[0] };
}

function readDeletionStatus(f, receiptCookie, { origin = ORIGIN, fetchSite = 'same-origin' } = {}) {
  return f.handler(new Request(ORIGIN + DELETION_STATUS, { headers: {
    cookie: receiptCookie, origin, 'sec-fetch-site': fetchSite,
  } }), f.env);
}

function manualDeletionCallback(f, login, started) {
  f.setRecentReauthentication(true);
  f.setNonce(started.authorize.searchParams.get('nonce'));
  // Synthetic provider tokens have second precision; represent an unambiguous
  // fresh interaction without a wall-clock sleep.
  f.sqlite.exec('UPDATE kinde_deletion_oauth_attempts SET issued_at_ms=issued_at_ms-5000, expires_at_ms=expires_at_ms-5000');
  return new Request(ORIGIN + DELETION_CALLBACK + '?code=synthetic-fresh-deletion&state='
    + started.authorize.searchParams.get('state'), {
    headers: { cookie: login.cookie + '; ' + started.browserCookie },
  });
}

void test('manual deletion HTTP remains private and paused without explicit configuration', async () => {
  const f = await fixture();
  try {
    const policy = candidateApiRoutePolicy('/v1/account/deletion/start');
    assert.deepEqual({ public: policy.public, identityOnly: policy.identityOnly,
      csrfRequired: policy.csrfRequired, emailVerifiedRequired: policy.emailVerifiedRequired },
    { public: false, identityOnly: true, csrfRequired: true, emailVerifiedRequired: false });
    assert.equal((await f.handler(f.post(DELETION_START), f.env)).status, 404);
    assert.equal((await f.handler(new Request(ORIGIN + DELETION_CALLBACK), f.env)).status, 404);
    assert.equal((await readDeletionStatus(f, '')).status, 404);
    const gateway = { APP_ORIGIN: ORIGIN, KINDE_HTTP: { fetch: request => f.handler(request, f.env) } };
    assert.equal((await frontend.fetch(f.post(DELETION_START), gateway)).status, 404);
    assert.equal((await frontend.fetch(new Request(ORIGIN + DELETION_CALLBACK), gateway)).status, 404);
    assert.equal((await frontend.fetch(new Request(ORIGIN + DELETION_STATUS), gateway)).status, 404);
    f.env.CF06_MANUAL_DELETION_ENABLED = 'enabled';
    for (const pin of [undefined, null, 2, '0', '02', '9007199254740992']) {
      f.env.CF06_RECOVERY_GENERATION = pin;
      assert.equal((await f.handler(f.post(DELETION_START), f.env)).status, 503);
    }
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_deletion_oauth_attempts').get().n, 0);
  } finally { f.close(); }
});

void test('manual deletion HTTP enforces session CSRF, encrypted target and Recovery before OAuth redirect', async () => {
  const f = await fixture();
  try {
    f.env.CF06_MANUAL_DELETION_ENABLED = 'enabled';
    f.env.CF06_RECOVERY_GENERATION = '2';
    const login = await f.login();
    assert.equal((await f.handler(f.post(DELETION_START, login.cookie, login.csrf), f.env)).status, 503,
      'a principal without an encrypted provider reference cannot request deletion');
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_deletion_oauth_attempts').get().n, 0);
    f.env.CF06_DELETION_ENROLLMENT_ENABLED = 'enabled';
    f.env.KINDE_ERASURE_KEY_B64 = Buffer.alloc(32, 77).toString('base64');
    f.env.KINDE_ERASURE_KEY_ID = 'synthetic-v1';
    const enrolled = await f.login();
    assert.equal((await f.handler(f.post(DELETION_START, enrolled.cookie, ''), f.env)).status, 403);
    assert.equal((await f.handler(f.post(DELETION_START, enrolled.cookie, 'wrong-csrf'), f.env)).status, 403);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_deletion_oauth_attempts').get().n, 0);
    f.env.CF06_RECOVERY_GENERATION = '3';
    assert.equal((await f.handler(f.post(DELETION_START, enrolled.cookie, enrolled.csrf), f.env)).status, 503);
    f.env.CF06_RECOVERY_GENERATION = '2';
    f.env.RECOVERY_DB.sqlite.exec("UPDATE recovery_control SET mode='sealed',generation=3");
    assert.equal((await f.handler(f.post(DELETION_START, enrolled.cookie, enrolled.csrf), f.env)).status, 503);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_deletion_oauth_attempts').get().n, 0);
  } finally { f.close(); }
});

void test('manual deletion HTTP accepts fresh signed owner and denies access independently without claiming erasure complete', async () => {
  const f = await fixture();
  try {
    f.env.CF06_DELETION_ENROLLMENT_ENABLED = 'enabled';
    f.env.KINDE_ERASURE_KEY_B64 = Buffer.alloc(32, 77).toString('base64');
    f.env.KINDE_ERASURE_KEY_ID = 'synthetic-v1';
    const login = await f.login();
    f.env.CF06_MANUAL_DELETION_ENABLED = 'enabled';
    f.env.CF06_RECOVERY_GENERATION = '2';
    const started = await beginManualDeletion(f, login);
    assert.equal((await readDeletionStatus(f, started.receiptCookie)).status, 404);
    const callback = manualDeletionCallback(f, login, started);
    const result = await f.handler(callback, f.env);
    assert.equal(result.status, 200);
    assert.match(await result.text(), /ancora in elaborazione/);
    assert.equal(result.headers.getSetCookie().length, 3);
    assert.equal(result.headers.getSetCookie().some(cookie => cookie.startsWith('__Host-logbook_delete_receipt=')), false);
    assert.equal(f.sqlite.prepare('SELECT status FROM auth_principals').get().status, 'disabled');
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_intents').get().n, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_requests').get().n, 1);
    assert.equal(f.env.RECOVERY_DB.sqlite.prepare('SELECT COUNT(*) AS n FROM recovery_account_erasure_denials').get().n, 1);
    assert.equal((await f.handler(f.post(SESSION, login.cookie), f.env)).status, 401);
    const received = await readDeletionStatus(f, started.receiptCookie);
    assert.equal(received.status, 200);
    assert.equal(received.headers.get('cache-control'), 'no-store');
    const status = await received.json();
    assert.deepEqual(Object.keys(status).sort(), ['receipt', 'state']);
    assert.equal(status.state, 'processing');
    assert.match(status.receipt, /^[a-f0-9]{16}$/);
    assert.equal(f.sqlite.prepare('SELECT receipt_hash FROM kinde_account_erasure_intents').get().receipt_hash.slice(0, 16), status.receipt);
    assert.equal((await f.handler(new Request(ORIGIN + DELETION_STATUS, {
      headers: { cookie: started.receiptCookie },
    }), f.env)).status, 200, 'a browser without Fetch Metadata still has a read-only capability');
    const gateway = { APP_ORIGIN: ORIGIN, KINDE_HTTP: { fetch: request => f.handler(request, f.env) } };
    const publicStatus = await frontend.fetch(new Request(ORIGIN + DELETION_STATUS, {
      headers: { cookie: started.receiptCookie, 'sec-fetch-site': 'same-origin' },
    }), gateway);
    assert.equal(publicStatus.status, 200);
    assert.deepEqual(await publicStatus.json(), status);
    assert.equal((await f.handler(callback, f.env)).status, 403);
    assert.equal(f.calls(), 2, 'callback retry cannot exchange another code');
  } finally { f.close(); }
});

void test('candidate PWA starts dedicated deletion with CSRF and can read the receipt after OAuth signs it out', async () => {
  const f = await fixture();
  try {
    f.env.CF06_DELETION_ENROLLMENT_ENABLED = 'enabled';
    f.env.KINDE_ERASURE_KEY_B64 = Buffer.alloc(32, 77).toString('base64');
    f.env.KINDE_ERASURE_KEY_ID = 'synthetic-v1';
    const login = await f.login();
    f.env.CF06_RECOVERY_GENERATION = '2';
    const gateway = { APP_ORIGIN: ORIGIN, KINDE_HTTP: { fetch: request => f.handler(request, f.env) } };
    const start = csrf => {
      const request = f.post(DELETION_START, login.cookie, csrf);
      request.headers.set('accept', 'application/json');
      return frontend.fetch(request, gateway);
    };
    assert.equal((await start(login.csrf)).status, 404);
    f.env.CF06_MANUAL_DELETION_ENABLED = 'enabled';
    assert.equal((await start('missing-csrf')).status, 403);
    const prepared = await start(login.csrf);
    assert.equal(prepared.status, 200);
    assert.equal(prepared.headers.get('cache-control'), 'no-store');
    assert.equal(prepared.headers.has('location'), false);
    const payload = await prepared.json();
    assert.deepEqual(Object.keys(payload), ['authorizationUrl']);
    const authorize = new URL(payload.authorizationUrl);
    assert.equal(authorize.origin, ISSUER);
    assert.equal(authorize.pathname, '/oauth2/auth');
    assert.equal(authorize.searchParams.get('max_age'), '0');
    assert.equal(authorize.searchParams.get('prompt'), 'login');
    assert.equal(authorize.searchParams.get('redirect_uri'), ORIGIN + DELETION_CALLBACK);
    const cookies = prepared.headers.getSetCookie();
    assert.equal(cookies.length, 2);
    for (const cookie of cookies) assert.match(cookie, /Secure; HttpOnly; SameSite=Lax/);
    const [browserCookie, receiptCookie] = cookies.map(cookie => cookie.split(';')[0]);
    assert.match(receiptCookie, /^__Host-logbook_delete_receipt=/);
    const capability = receiptCookie.split('=')[1];
    const binding = createHash('sha256').update(capability).digest('hex');
    assert.equal(prepared.headers.get('x-logbook-deletion-receipt-binding'), binding);
    assert.equal(JSON.stringify(payload).includes(capability), false);
    assert.equal((await readDeletionStatus(f, receiptCookie)).status, 404);

    const callback = manualDeletionCallback(f, login, { authorize, browserCookie });
    callback.headers.set('accept', 'text/html,application/xhtml+xml');
    const accepted = await frontend.fetch(callback, gateway);
    assert.equal(accepted.status, 200);
    assert.match(accepted.headers.get('content-type'), /^text\/html/);
    assert.match(await accepted.text(), /href="\/"[^>]*>Torna a TheLogBook/);
    assert.equal(accepted.headers.getSetCookie().length, 3);
    assert.equal((await f.handler(f.post(SESSION, login.cookie), f.env)).status, 401);
    const requestStatus = binding => frontend.fetch(new Request(ORIGIN + DELETION_STATUS, {
      headers: { cookie: receiptCookie, 'sec-fetch-site': 'same-origin',
        'x-logbook-deletion-receipt-binding': binding },
    }), gateway);
    const received = await requestStatus(binding);
    assert.equal(received.status, 200);
    assert.equal((await received.json()).state, 'processing');
    assert.equal(received.headers.has('x-logbook-deletion-receipt-binding'), false);
    assert.equal((await requestStatus('f'.repeat(64))).status, 404);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_completions').get().n, 0);
  } finally { f.close(); }
});

void test('post-session receipt is single-attempt, same-origin, read-only and fails closed on Recovery loss', async () => {
  const f = await fixture();
  try {
    f.env.CF06_DELETION_ENROLLMENT_ENABLED = 'enabled';
    f.env.KINDE_ERASURE_KEY_B64 = Buffer.alloc(32, 77).toString('base64');
    f.env.KINDE_ERASURE_KEY_ID = 'synthetic-v1';
    const login = await f.login();
    f.env.CF06_MANUAL_DELETION_ENABLED = 'enabled';
    f.env.CF06_RECOVERY_GENERATION = '2';
    const first = await beginManualDeletion(f, login);
    const second = await beginManualDeletion(f, login);
    assert.notEqual(first.receiptCookie, second.receiptCookie);
    assert.equal((await f.handler(manualDeletionCallback(f, login,
      { ...first, browserCookie: second.browserCookie }), f.env)).status, 403,
      'a superseded browser capability cannot accept the earlier OAuth state');
    const actual = await f.handler(manualDeletionCallback(f, login, second), f.env);
    assert.equal(actual.status, 200);

    assert.equal((await readDeletionStatus(f, first.receiptCookie)).status, 404);
    assert.equal((await readDeletionStatus(f, second.receiptCookie, { origin: 'https://other.invalid' })).status, 403);
    assert.equal((await readDeletionStatus(f, second.receiptCookie, { fetchSite: 'cross-site' })).status, 403);
    assert.equal((await readDeletionStatus(f, second.browserCookie)).status, 404);
    assert.equal((await f.handler(new Request(ORIGIN + DELETION_STATUS, { method: 'POST',
      headers: { origin: ORIGIN, cookie: second.receiptCookie, 'sec-fetch-site': 'same-origin' },
    }), f.env)).status, 405);
    assert.equal((await readDeletionStatus(f, second.receiptCookie + '; ' + second.receiptCookie)).status, 404);
    assert.equal((await readDeletionStatus(f, second.receiptCookie)).status, 200);

    f.env.AUTH_RATE_LIMITER.limit = async () => ({ success: false });
    assert.equal((await readDeletionStatus(f, second.receiptCookie)).status, 429);
    f.env.AUTH_RATE_LIMITER.limit = async () => ({ success: true });
    const db = f.env.DB;
    f.env.DB = { withSession() { throw Error('synthetic quota exhausted'); } };
    assert.equal((await readDeletionStatus(f, second.receiptCookie)).status, 503);
    f.env.DB = db;

    f.env.RECOVERY_DB.sqlite.exec("UPDATE recovery_control SET mode='sealed', generation=3");
    assert.equal((await readDeletionStatus(f, second.receiptCookie)).status, 503);
    f.env.RECOVERY_DB.sqlite.exec("UPDATE recovery_control SET mode='open', generation=4");
    assert.equal((await readDeletionStatus(f, second.receiptCookie)).status, 503,
      'an independently reopened generation cannot attest the original receipt');
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_completions').get().n, 0);
  } finally { f.close(); }
});

void test('durable receipt reports recorded without misrepresenting an independently unaccepted intent', async () => {
  const f = await fixture();
  try {
    f.env.CF06_DELETION_ENROLLMENT_ENABLED = 'enabled';
    f.env.KINDE_ERASURE_KEY_B64 = Buffer.alloc(32, 77).toString('base64');
    f.env.KINDE_ERASURE_KEY_ID = 'synthetic-v1';
    const login = await f.login();
    f.env.CF06_MANUAL_DELETION_ENABLED = 'enabled';
    f.env.CF06_RECOVERY_GENERATION = '2';
    const started = await beginManualDeletion(f, login);
    const callback = manualDeletionCallback(f, login, started);
    // Recovery write failure after the immutable primary intent records the
    // decision, while the original session is still active.
    const original = f.env.RECOVERY_DB.withSession;
    f.env.RECOVERY_DB.withSession = function (policy) {
      const primary = original.call(this, policy);
      return { prepare(sql) {
        if (sql.includes('INSERT INTO recovery_account_erasure_denials')) {
          return { bind() { return { async run() { throw Error('offline'); } }; } };
        }
        return primary.prepare(sql);
      } };
    };
    assert.equal((await f.handler(callback, f.env)).status, 503);
    f.env.RECOVERY_DB.withSession = original;
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_intents').get().n, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_requests').get().n, 0);
    const status = await readDeletionStatus(f, started.receiptCookie);
    assert.equal(status.status, 200);
    assert.equal((await status.json()).state, 'recorded');
    assert.equal((await f.handler(f.post(SESSION, login.cookie), f.env)).status, 200);
  } finally { f.close(); }
});

void test('manual deletion HTTP refuses a Recovery generation switch after starting OAuth', async () => {
  const f = await fixture();
  try {
    f.env.CF06_DELETION_ENROLLMENT_ENABLED = 'enabled';
    f.env.KINDE_ERASURE_KEY_B64 = Buffer.alloc(32, 77).toString('base64');
    f.env.KINDE_ERASURE_KEY_ID = 'synthetic-v1';
    const login = await f.login();
    f.env.CF06_MANUAL_DELETION_ENABLED = 'enabled';
    f.env.CF06_RECOVERY_GENERATION = '2';
    const started = await beginManualDeletion(f, login);
    const callback = manualDeletionCallback(f, login, started);
    f.env.RECOVERY_DB.sqlite.exec("UPDATE recovery_control SET mode='sealed',generation=3");
    f.env.RECOVERY_DB.sqlite.exec("UPDATE recovery_control SET mode='open',generation=4");
    assert.equal((await f.handler(callback, f.env)).status, 503);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_intents').get().n, 0);
    assert.equal(f.env.RECOVERY_DB.sqlite.prepare('SELECT COUNT(*) AS n FROM recovery_account_erasure_denials').get().n, 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_deletion_oauth_attempts').get().n, 1);
  } finally { f.close(); }
});

void test('edge OAuth rate limiting separates clients, groups IPv6 and ignores supplied bucket headers', async () => {
  const f = await fixture();
  try {
    const keys = [];
    const forwarded = [];
    f.env.AUTH_RATE_LIMITER.limit = async ({ key }) => {
      const first = !keys.includes(key);
      keys.push(key);
      return { success: first };
    };
    const env = {
      APP_ORIGIN: ORIGIN,
      SESSION_RATE_LIMITER: { limit: async () => ({ success: true }) },
      KINDE_HTTP: { fetch(request) {
        forwarded.push(request);
        return f.handler(request, f.env);
      } },
    };
    function send(path, ip, { edge = true, upstream, cookie } = {}) {
      const headers = new Headers({
        'CF-Connecting-IP': ip, 'X-Logbook-OAuth-Bucket': 'f'.repeat(64),
        'X-Forwarded-For': '198.51.100.254', Origin: ORIGIN,
      });
      if (upstream) headers.set('CF-Worker', upstream);
      if (cookie) headers.set('Cookie', cookie);
      const request = new Request(ORIGIN + path, {
        method: path.startsWith(CALLBACK) ? 'GET' : 'POST', headers,
      });
      if (edge) Object.defineProperty(request, 'cf', { value: { colo: 'SYN' } });
      return frontend.fetch(request, env);
    }

    const first = await send(START, '192.0.2.10');
    assert.equal(first.status, 303);
    assert.equal((await send(START, '192.0.2.10')).status, 429);
    assert.equal((await send(START, '::ffff:192.0.2.10')).status, 429);
    assert.equal((await send(START, '192.0.2.11')).status, 303);
    assert.equal((await send(START, '2001:db8::10')).status, 303);
    assert.equal((await send(START, '2001:0DB8:0:0:8:0:0:11')).status, 429);
    assert.equal((await send(START, '2001:db8:0:1::10')).status, 303);
    assert.equal((await send(START, '192.0.2.12', { edge: false })).status, 303);
    assert.equal((await send(START, '192.0.2.13', { upstream: 'other.invalid' })).status, 429);
    assert.equal((await send(START, '192.0.2.14, 192.0.2.15')).status, 429);
    const callback = CALLBACK + '?error=access_denied&state='
      + new URL(first.headers.get('location')).searchParams.get('state');
    const cookie = first.headers.getSetCookie()[0].split(';')[0];
    assert.equal((await send(callback, '192.0.2.10', { cookie })).status, 401);
    assert.equal((await send(callback, '192.0.2.10', { cookie })).status, 429);
    assert.equal((await send(SESSION, '192.0.2.10')).status, 401);
    assert.equal(forwarded.at(-1).headers.has('x-logbook-oauth-bucket'), false);
    assert.equal(keys[0], keys[10].replace('callback', 'start'));
    assert.equal(keys[10], keys[11]);
    assert.ok(keys.every(key => !key.includes('192.0.2') && !key.includes('f'.repeat(64))));
    assert.ok(forwarded.every(request => !request.headers.has('cf-connecting-ip')
      && !request.headers.has('x-forwarded-for')));
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 4);
    assert.equal(f.calls(), 0);
  } finally { f.close(); }
});

void test('same-origin HTTP start and callback issue only a signed, verified session', async () => {
  const f = await fixture();
  try {
    const login = await f.login();
    assert.ok(login.setCookies[0].startsWith('__Host-logbook_session='));
    assert.match(login.setCookies[0], /HttpOnly; SameSite=Lax/);
    assert.match(login.setCookies[1], /^__Host-logbook_csrf=/);
    assert.equal(f.calls(), 1);
    assert.equal((await f.handler(login.callbackRequest, f.env)).status, 400);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 1);
    const status = await f.handler(f.post(SESSION, login.cookie), f.env);
    assert.equal(status.status, 200);
    assert.equal(status.headers.get('Cache-Control'), 'no-store');
    const body = await status.json();
    assert.deepEqual(Object.keys(body).sort(), [
      'authenticated', 'emailVerified', 'fenceEpoch', 'healthConsentRevision', 'uid',
    ]);
    assert.match(body.uid, /^k_[A-Za-z0-9_-]{43}$/);
    assert.equal(body.emailVerified, true);
    assert.equal(body.healthConsentRevision, 0);
    assert.equal(Object.hasOwn(body, 'sessionHash'), false);
  } finally { f.close(); }
});

void test('candidate deletion enrollment seals the verified provider subject before session issuance', async () => {
  const f = await fixture();
  try {
    f.env.CF06_DELETION_ENROLLMENT_ENABLED = 'enabled';
    f.env.KINDE_ERASURE_KEY_B64 = Buffer.alloc(32, 79).toString('base64');
    f.env.KINDE_ERASURE_KEY_ID = 'cf06-test-v1';
    const first = await f.login();
    const rows = f.sqlite.prepare('SELECT * FROM kinde_erasure_targets').all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].key_id, 'cf06-test-v1');
    assert.ok(!JSON.stringify(rows).includes('kp_synthetic_user_20261114'));
    assert.equal((await f.handler(f.post(SESSION, first.cookie), f.env)).status, 200);

    // A new verified callback must prove and reuse the exact same target,
    // not overwrite the previous immutable provider deletion reference.
    await f.login();
    assert.deepEqual(f.sqlite.prepare('SELECT * FROM kinde_erasure_targets').all(), rows);

    f.setSubject('kp_different_synthetic_account');
    await f.login();
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_erasure_targets').get().n, 2);
  } finally { f.close(); }
});

void test('candidate deletion enrollment refuses invalid or rotated keys without issuing a session', async () => {
  const f = await fixture();
  try {
    f.env.CF06_DELETION_ENROLLMENT_ENABLED = 'enabled';
    f.env.KINDE_ERASURE_KEY_ID = 'cf06-test-v1';
    for (const invalid of [undefined, 'not-base64', Buffer.alloc(31, 79).toString('base64')]) {
      f.env.KINDE_ERASURE_KEY_B64 = invalid;
      assert.equal((await f.handler(f.post(START), f.env)).status, 503);
    }
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 0);
    f.env.KINDE_ERASURE_KEY_B64 = Buffer.alloc(32, 79).toString('base64');
    await f.login();
    const before = f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n;
    f.env.KINDE_ERASURE_KEY_B64 = Buffer.alloc(32, 80).toString('base64');
    const start = await f.handler(f.post(START), f.env);
    assert.equal(start.status, 303);
    const authorize = new URL(start.headers.get('location'));
    f.setNonce(authorize.searchParams.get('nonce'));
    const browserCookie = start.headers.getSetCookie()[0].split(';')[0];
    const callback = new Request('https://candidate.invalid/api/auth/kinde/callback?code=synthetic-code-rotate&state='
      + authorize.searchParams.get('state'), { headers: { cookie: browserCookie } });
    assert.equal((await f.handler(callback, f.env)).status, 503);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, before);
  } finally { f.close(); }
});

void test('enrollment key rotation preserves old-account login and seals only new subjects under the new key', async () => {
  const f = await fixture();
  try {
    const firstKey = Buffer.alloc(32, 79).toString('base64');
    const secondKey = Buffer.alloc(32, 80).toString('base64');
    f.env.CF06_DELETION_ENROLLMENT_ENABLED = 'enabled';
    f.env.KINDE_ERASURE_KEY_B64 = firstKey;
    f.env.KINDE_ERASURE_KEY_ID = 'key-v1';
    await f.login();
    const before = f.sqlite.prepare('SELECT * FROM kinde_erasure_targets').all();
    assert.equal(before.length, 1);

    f.env.KINDE_ERASURE_KEY_B64 = secondKey;
    f.env.KINDE_ERASURE_KEY_ID = 'key-v2';
    f.env.KINDE_ERASURE_PREVIOUS_KEY_ID = 'key-v1';
    f.env.KINDE_ERASURE_PREVIOUS_KEY_B64 = firstKey;
    await f.login();
    assert.deepEqual(f.sqlite.prepare('SELECT * FROM kinde_erasure_targets').all(), before,
      'immutable old ciphertext and key identifier must not be rewrapped on login');

    f.setSubject('kp_other-rotation-synthetic');
    await f.login();
    const all = f.sqlite.prepare('SELECT key_id FROM kinde_erasure_targets ORDER BY key_id').all()
      .map(row => row.key_id);
    assert.deepEqual(all, ['key-v1', 'key-v2']);
    f.env.KINDE_ERASURE_PREVIOUS_KEY_B64 = undefined;
    f.env.KINDE_ERASURE_PREVIOUS_KEY_ID = undefined;
    await f.login();
    f.setSubject('kp_synthetic_user_20261114');
    const sessions = f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n;
    const start = await f.handler(f.post(START), f.env);
    const authorize = new URL(start.headers.get('location'));
    f.setNonce(authorize.searchParams.get('nonce'));
    const callback = new Request(ORIGIN + CALLBACK + '?code=rotation-without-former-key&state='
      + authorize.searchParams.get('state'), { headers: {
      cookie: start.headers.getSetCookie()[0].split(';')[0],
    } });
    assert.equal((await f.handler(callback, f.env)).status, 503);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, sessions);
    assert.deepEqual(f.sqlite.prepare('SELECT key_id FROM kinde_erasure_targets ORDER BY key_id').all()
      .map(row => row.key_id), all);
  } finally { f.close(); }
});

void test('a live Kinde session reports a non-current email proof without changing cookie or epoch', async () => {
  const f = await fixture();
  try {
    const login = await f.login();
    const first = await f.handler(f.post(SESSION, login.cookie), f.env);
    assert.equal(first.status, 200);
    const verified = await first.json();
    assert.equal(verified.emailVerified, true);
    assert.equal((await cloudCall(f, '/v1/consent/initial', login, acceptance)).status, 200);
    const before = f.sqlite.prepare('SELECT * FROM auth_sessions WHERE uid=?').get(verified.uid);
    assert.ok(before);
    const sessionCount = f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n;

    // A future-dated proof is the only non-current verification that keeps
    // this D1 schema's session epoch: clearing the proof requires an epoch bump.
    f.sqlite.prepare('UPDATE auth_principals SET verified_at_ms=? WHERE uid=?')
      .run(Date.now() + 3_600_000, verified.uid);
    const result = await f.handler(f.post(SESSION, login.cookie), f.env);
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), {
      ...verified, emailVerified: false, healthConsentRevision: 1,
    });
    assert.equal(result.headers.get('Cache-Control'), 'no-store');
    assert.equal(result.headers.get('Set-Cookie'), null);
    assert.deepEqual(f.sqlite.prepare('SELECT * FROM auth_sessions WHERE uid=?').get(verified.uid), before);
    assert.equal((await cloudCall(f, '/v1/sync/control', login, {})).status, 401);
    assert.equal((await cloudCall(f, '/v1/cloud-key/sync', login)).status, 401);
    assert.equal((await cloudCall(f, '/v1/consent/initial', login, acceptance)).status, 401);
    await assert.rejects(issueVerifiedSession(f.db, verified.uid));
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, sessionCount);

    const withdrawn = await cloudCall(f, '/v1/consent/withdraw', login, {
      action: 'withdraw', expectedRevision: 1, confirmsErasure: true,
    });
    assert.equal(withdrawn.status, 200);
    assert.equal((await f.handler(f.post(SESSION, login.cookie), f.env)).status, 200);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, sessionCount);
  } finally { f.close(); }
});

void test('real email-proof removal requires a new epoch and denies the original session', async () => {
  const f = await fixture();
  try {
    const login = await f.login();
    const verified = await (await f.handler(f.post(SESSION, login.cookie), f.env)).json();
    const before = f.sqlite.prepare('SELECT * FROM auth_sessions WHERE uid=?').get(verified.uid);
    assert.throws(() => f.sqlite.prepare(
      'UPDATE auth_principals SET verified_at_ms=NULL WHERE uid=?',
    ).run(verified.uid), /auth-principal-regression/);
    assert.equal((await f.handler(f.post(SESSION, login.cookie), f.env)).status, 200);

    f.sqlite.prepare('UPDATE auth_principals SET verified_at_ms=NULL, auth_epoch=auth_epoch+1 WHERE uid=?')
      .run(verified.uid);
    assert.deepEqual(f.sqlite.prepare('SELECT * FROM auth_sessions WHERE uid=?').get(verified.uid), before);
    assert.equal((await f.handler(f.post(SESSION, login.cookie), f.env)).status, 401);
    await assert.rejects(issueVerifiedSession(f.db, verified.uid));
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 1);
  } finally { f.close(); }
});

void test('independent denial blocks re-provisioning an account missing from restored application D1', async () => {
  const f = await fixture();
  try {
    f.env.CF08_IDENTITY_RECOVERY_FENCE = 'enabled';
    f.env.CF06_RECOVERY_GENERATION = '2';
    const subject = 'kp_deleted_before_snapshot';
    const uid = await deriveKindeOwnerId(ISSUER, subject);
    f.setSubject(subject);
    f.env.RECOVERY_DB.sqlite.prepare(
      'INSERT INTO recovery_account_erasure_denials(uid,intent_digest) VALUES (?,?)'
    ).run(uid, 'd'.repeat(64));
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 0,
      'application snapshot has lost the original principal');
    const started = await f.handler(f.post(START), f.env);
    assert.equal(started.status, 303);
    const redirect = new URL(started.headers.get('Location'));
    f.setNonce(redirect.searchParams.get('nonce'));
    const browser = started.headers.getSetCookie()[0].split(';')[0];
    const callback = new Request(ORIGIN + CALLBACK + '?code=synthetic-restored&state='
      + redirect.searchParams.get('state'), { headers: { cookie: browser } });
    const blocked = await f.handler(callback, f.env);
    assert.equal(blocked.status, 503);
    assert.equal(blocked.headers.getSetCookie().length, 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 0);
    assert.equal((await f.handler(callback, f.env)).status, 400, 'one-use state is still consumed');
  } finally { f.close(); }
});

void test('sealed Recovery rejects Kinde before a new account is written to application D1', async () => {
  const f = await fixture();
  try {
    f.env.CF08_IDENTITY_RECOVERY_FENCE = 'enabled';
    f.env.CF06_RECOVERY_GENERATION = '2';
    const started = await f.handler(f.post(START), f.env);
    assert.equal(started.status, 303);
    const redirect = new URL(started.headers.get('Location'));
    f.setNonce(redirect.searchParams.get('nonce'));
    const browserCookie = started.headers.getSetCookie()[0].split(';')[0];
    f.env.RECOVERY_DB.sqlite.exec("UPDATE recovery_control SET mode='sealed',generation=3");
    const refusedStart = await f.handler(f.post(START), f.env);
    assert.equal(refusedStart.status, 503, 'do not redirect to Kinde when Recovery is sealed');
    assert.equal(refusedStart.headers.get('location'), null);
    assert.equal(refusedStart.headers.getSetCookie().length, 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 1);
    // A login that started while open must also be refused if the registry
    // becomes unavailable before the signed callback proves its owner.
    const callback = new Request(ORIGIN + CALLBACK + '?code=synthetic-sealed&state='
      + redirect.searchParams.get('state'), { headers: { cookie: browserCookie } });
    const blocked = await f.handler(callback, f.env);
    assert.equal(blocked.status, 503);
    assert.equal(blocked.headers.getSetCookie().length, 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 0);
    assert.equal(f.calls(), 0, 'sealed Recovery rejects before exchanging a provider code');
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 1);
    assert.equal((await f.handler(callback, f.env)).status, 503);
    f.env.RECOVERY_DB.sqlite.exec("UPDATE recovery_control SET mode='open',generation=4");
    f.env.CF06_RECOVERY_GENERATION = '4';
    assert.equal((await f.handler(callback, f.env)).status, 400, 'old generation state cannot be redeemed');
    assert.equal(f.calls(), 0);
    await f.login();
    assert.equal(f.calls(), 1);
  } finally { f.close(); }
});

void test('Kinde OAuth start refuses partial or stale Recovery config without creating PKCE state', async () => {
  const f = await fixture();
  try {
    f.env.CF08_IDENTITY_RECOVERY_FENCE = 'enabled';
    f.env.CF06_RECOVERY_GENERATION = '2';
    for (const route of [START, '/api/auth/kinde/register']) {
      const first = await f.handler(f.post(route), f.env);
      assert.equal(first.status, 303, 'fully pinned open Recovery permits initial OAuth redirect');
    }
    const before = f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n;
    for (const changes of [
      { CF08_IDENTITY_RECOVERY_FENCE: 'disabled' },
      { CF06_RECOVERY_GENERATION: undefined },
      { CF06_RECOVERY_GENERATION: '02' },
      { CF06_RECOVERY_GENERATION: '3' },
      { RECOVERY_DB: undefined },
      { RECOVERY_DB: f.env.DB },
      { RECOVERY_DB: { withSession() { throw new Error('D1 unavailable'); } } },
    ]) {
      for (const route of [START, '/api/auth/kinde/register']) {
        const refused = await f.handler(f.post(route), { ...f.env, ...changes });
        assert.equal(refused.status, 503, route + ': incomplete Recovery setup');
        assert.equal(refused.headers.get('location'), null);
        assert.equal(refused.headers.getSetCookie().length, 0);
        assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n,
          before, 'a rejected start must not mint a reusable OAuth state');
      }
    }
  } finally { f.close(); }
});

void test('Recovery seal between preflight and OAuth state insertion withholds browser redirect', async () => {
  const f = await fixture();
  try {
    f.env.CF08_IDENTITY_RECOVERY_FENCE = 'enabled';
    f.env.CF06_RECOVERY_GENERATION = '2';
    const recovery = f.env.RECOVERY_DB;
    let reads = 0;
    f.env.RECOVERY_DB = {
      withSession(mode) {
        const db = recovery.withSession(mode);
        return { prepare(sql) {
          const stmt = db.prepare(sql);
          if (!sql.includes('SELECT mode, generation FROM recovery_control')) return stmt;
          return { async first() {
            if (++reads === 2) {
              recovery.sqlite.exec("UPDATE recovery_control SET mode='sealed',generation=3");
            }
            return stmt.first();
          } };
        } };
      },
    };
    const refused = await f.handler(f.post(START), f.env);
    assert.equal(reads, 2, 'the second independent read follows durable state insertion');
    assert.equal(refused.status, 503);
    assert.equal(refused.headers.get('location'), null);
    assert.equal(refused.headers.getSetCookie().length, 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 1,
      'an orphan PKCE state is not a browser credential and is bounded by expiry');
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 0);
  } finally { f.close(); }
});

void test('opt-in Recovery fences Kinde identity, callback issuance and every private AuthGate route', async () => {
  const f = await fixture();
  try {
    f.env.CF08_IDENTITY_RECOVERY_FENCE = 'enabled';
    f.env.CF06_RECOVERY_GENERATION = '2';
    const login = await f.login();
    const session = await f.handler(f.post(SESSION, login.cookie), f.env);
    assert.equal(session.status, 200);
    const { uid } = await session.json();
    assert.equal((await cloudCall(f, '/v1/consent/status', login)).status, 200);

    // Independent denial survives while the application still contains the
    // old active principal and unrevoked session (the rollback threat).
    f.env.RECOVERY_DB.sqlite.prepare(
      'INSERT INTO recovery_account_erasure_denials(uid,intent_digest) VALUES (?,?)'
    ).run(uid, 'c'.repeat(64));
    assert.equal(f.sqlite.prepare('SELECT status FROM auth_principals WHERE uid=?').get(uid).status, 'active');
    assert.equal((await f.handler(f.post(SESSION, login.cookie), f.env)).status, 503);
    assert.equal((await cloudCall(f, '/v1/consent/status', login)).status, 503);

    const started = await f.handler(f.post(START), f.env);
    assert.equal(started.status, 303);
    const url = new URL(started.headers.get('Location'));
    f.setNonce(url.searchParams.get('nonce'));
    const browser = started.headers.getSetCookie()[0].split(';')[0];
    const callback = new Request(ORIGIN + CALLBACK + '?code=synthetic-repeat&state='
      + url.searchParams.get('state'), { headers: { cookie: browser } });
    const blocked = await f.handler(callback, f.env);
    assert.equal(blocked.status, 503);
    assert.equal(blocked.headers.getSetCookie().length, 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 1);
    assert.equal((await f.handler(callback, f.env)).status, 400, 'OAuth state must stay one-use');

    f.setSubject('kp_other_verified_owner');
    const other = await f.login();
    assert.equal((await f.handler(f.post(SESSION, other.cookie), f.env)).status, 200,
      'a denial must not spread to a different owner');
    assert.equal((await f.handler(f.post(SESSION, login.cookie), f.env)).status, 503);
  } finally { f.close(); }
});

void test('opt-in AuthGate observes an account denial between Recovery snapshots', async () => {
  const f = await fixture();
  try {
    const login = await f.login();
    const before = await f.handler(f.post(SESSION, login.cookie), f.env);
    const { uid } = await before.json();
    f.env.CF08_IDENTITY_RECOVERY_FENCE = 'enabled';
    f.env.CF06_RECOVERY_GENERATION = '2';
    const recovery = f.env.RECOVERY_DB;
    let reads = 0;
    f.env.RECOVERY_DB = {
      withSession(mode) {
        const db = recovery.withSession(mode);
        return { prepare(sql) {
          const statement = db.prepare(sql);
          if (!sql.includes('AS denied FROM recovery_control')) return statement;
          return { bind(...args) {
            const bound = statement.bind(...args);
            return { async first() {
              if (++reads === 2) {
                // A terminal decision may commit after the first primary
                // owner proof without changing registry mode or generation.
                recovery.sqlite.prepare(
                  'INSERT INTO recovery_account_erasure_denials(uid,intent_digest) VALUES (?,?)'
                ).run(uid, 'a'.repeat(64));
              }
              return bound.first();
            } };
          } };
        } };
      },
    };
    const denied = await f.handler(f.post(SESSION, login.cookie), f.env);
    assert.equal(reads, 2, 'two independent owner+generation snapshots are mandatory');
    assert.equal(denied.status, 503, 'do not return an authenticated identity after the deny');
    assert.equal(denied.headers.getSetCookie().length, 0);
    assert.equal(f.sqlite.prepare('SELECT status FROM auth_principals WHERE uid=?').get(uid).status,
      'active', 'a restored application principal is not proof against Recovery');
    assert.equal((await f.handler(f.post(SESSION, login.cookie), f.env)).status, 503);
    assert.equal((await cloudCall(f, '/v1/consent/status', login)).status, 503);
  } finally { f.close(); }
});

void test('opt-in identity Recovery refuses missing, aliased, unpinned and resealed registries', async () => {
  const f = await fixture();
  try {
    const login = await f.login();
    const status = (env = f.env) => f.handler(f.post(SESSION, login.cookie), env);
    assert.equal((await status()).status, 200, 'existing identity-only flow is unchanged');
    f.env.CF08_IDENTITY_RECOVERY_FENCE = 'enabled';
    f.env.CF06_RECOVERY_GENERATION = '2';
    assert.equal((await status()).status, 200);
    for (const pin of [undefined, '0', '02', '3', '9007199254740992']) {
      assert.equal((await status({ ...f.env, CF06_RECOVERY_GENERATION: pin })).status, 503);
    }
    assert.equal((await status({ ...f.env, RECOVERY_DB: undefined })).status, 503);
    assert.equal((await status({ ...f.env, RECOVERY_DB: f.env.DB })).status, 503);
    assert.equal((await status({ ...f.env, CF08_IDENTITY_RECOVERY_FENCE: 'enabld' })).status, 503);
    f.env.RECOVERY_DB.sqlite.exec("UPDATE recovery_control SET mode='sealed',generation=3");
    assert.equal((await status()).status, 503);
    assert.equal((await cloudCall(f, '/v1/consent/status', login)).status, 503);
    f.env.RECOVERY_DB.sqlite.exec("UPDATE recovery_control SET mode='open',generation=4");
    assert.equal((await status()).status, 503, 'generation pin must not follow seal/reopen');
    f.env.CF06_RECOVERY_GENERATION = '4';
    assert.equal((await status()).status, 200);
  } finally { f.close(); }
});

void test('a Recovery seal during OAuth issuance cannot return a successful cookie', async () => {
  const f = await fixture();
  try {
    f.env.CF08_IDENTITY_RECOVERY_FENCE = 'enabled';
    f.env.CF06_RECOVERY_GENERATION = '2';
    const recovery = f.env.RECOVERY_DB;
    let sealedAfterIssuance = false;
    f.env.RECOVERY_DB = {
      withSession(mode) {
        const db = recovery.withSession(mode);
        return { prepare(sql) {
          const statement = db.prepare(sql);
          if (!sql.includes('AS denied FROM recovery_control')) return statement;
          return { bind(...args) {
            const bound = statement.bind(...args);
            return { async first() {
              // Trigger only on the first combined owner/generation proof
              // after the durable session INSERT, not during OAuth start.
              if (!sealedAfterIssuance && f.sqlite.prepare(
                'SELECT COUNT(*) AS n FROM auth_sessions'
              ).get().n === 1) {
                sealedAfterIssuance = true;
                recovery.sqlite.exec("UPDATE recovery_control SET mode='sealed',generation=3");
              }
              return bound.first();
            } };
          } };
        } };
      },
    };
    const started = await f.handler(f.post(START), f.env);
    assert.equal(started.status, 303);
    const url = new URL(started.headers.get('Location'));
    f.setNonce(url.searchParams.get('nonce'));
    const browser = started.headers.getSetCookie()[0].split(';')[0];
    const callback = new Request(ORIGIN + CALLBACK + '?code=synthetic-racing&state='
      + url.searchParams.get('state'), { headers: { cookie: browser } });
    const completed = await f.handler(callback, f.env);
    assert.equal(sealedAfterIssuance, true, 'the race must occur after a durable session INSERT');
    assert.equal(completed.status, 503);
    assert.equal(completed.headers.getSetCookie().length, 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 1,
      'unreturned random session token is not an authenticated user receipt');
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 0);
    assert.equal((await f.handler(callback, f.env)).status, 503);
    recovery.sqlite.exec("UPDATE recovery_control SET mode='open',generation=4");
    f.env.CF06_RECOVERY_GENERATION = '4';
    assert.equal((await f.handler(callback, f.env)).status, 400);
  } finally { f.close(); }
});

void test('a terminal account denial during OAuth issuance prevents returning any session cookie', async () => {
  const f = await fixture();
  try {
    f.env.CF08_IDENTITY_RECOVERY_FENCE = 'enabled';
    f.env.CF06_RECOVERY_GENERATION = '2';
    const recovery = f.env.RECOVERY_DB;
    let postIssueReads = 0;
    f.env.RECOVERY_DB = {
      withSession(mode) {
        const db = recovery.withSession(mode);
        return { prepare(sql) {
          const statement = db.prepare(sql);
          if (!sql.includes('AS denied FROM recovery_control')) return statement;
          return { bind(...args) {
            const bound = statement.bind(...args);
            return { async first() {
              if (f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n === 1
                && ++postIssueReads === 2) {
                const { uid } = f.sqlite.prepare('SELECT uid FROM auth_principals').get();
                recovery.sqlite.prepare(
                  'INSERT INTO recovery_account_erasure_denials(uid,intent_digest) VALUES (?,?)'
                ).run(uid, 'b'.repeat(64));
              }
              return bound.first();
            } };
          } };
        } };
      },
    };
    const started = await f.handler(f.post(START), f.env);
    assert.equal(started.status, 303);
    const url = new URL(started.headers.get('Location'));
    f.setNonce(url.searchParams.get('nonce'));
    const browser = started.headers.getSetCookie()[0].split(';')[0];
    const callback = new Request(ORIGIN + CALLBACK + '?code=synthetic-denial-race&state='
      + url.searchParams.get('state'), { headers: { cookie: browser } });
    const completed = await f.handler(callback, f.env);
    assert.equal(postIssueReads, 2, 'the second post-issuance Recovery snapshot must execute');
    assert.equal(completed.status, 503);
    assert.equal(completed.headers.getSetCookie().length, 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 1,
      'a durable token that was never returned must not authorize its holder');
    assert.equal((await f.handler(callback, f.env)).status, 400, 'callback remains one-use');
  } finally { f.close(); }
});

void test('session status fails closed for revoked, expired, superseded or disabled accounts', async () => {
  // Backdate issuance and expiry together: issued_at+1 may still be in the
  // future on a fast run, and the schema requires expiry > issuance.
  const scenarios = [
    ['revoked', 'UPDATE auth_sessions SET revoked_at_ms=issued_at_ms'],
    ['idle-expired', 'UPDATE auth_sessions SET issued_at_ms=issued_at_ms-60000, idle_expires_at_ms=issued_at_ms-30000'],
    ['absolute-expired', 'UPDATE auth_sessions SET issued_at_ms=issued_at_ms-60000, idle_expires_at_ms=issued_at_ms-30000, absolute_expires_at_ms=issued_at_ms-30000'],
    ['epoch-changed', 'UPDATE auth_principals SET auth_epoch=auth_epoch+1'],
    ['owner-disabled', "UPDATE auth_principals SET status='disabled'"],
  ];
  for (const [name, mutation] of scenarios) {
    const f = await fixture();
    try {
      const login = await f.login();
      assert.equal((await f.handler(f.post(SESSION, login.cookie), f.env)).status, 200, name);
      f.sqlite.exec(mutation);
      if (name.endsWith('expired')) {
        const expired = f.sqlite.prepare('SELECT idle_expires_at_ms,absolute_expires_at_ms FROM auth_sessions').get();
        assert.ok(expired.idle_expires_at_ms < Date.now(), name);
        if (name === 'absolute-expired') assert.ok(expired.absolute_expires_at_ms < Date.now(), name);
      }
      const response = await f.handler(f.post(SESSION, login.cookie), f.env);
      assert.equal(response.status, 401, name);
      assert.deepEqual(await response.json(), { error: 'unauthorized' }, name);
      assert.equal(response.headers.get('Cache-Control'), 'no-store');
    } finally { f.close(); }
  }
});

void test('session status uses trusted owner, and rejects malformed private-gate claims', async () => {
  const f = await fixture();
  try {
    const a = await f.login();
    const ownerA = await (await f.handler(f.post(SESSION, a.cookie), f.env)).json();
    f.setSubject('kp_other_synthetic_user_20261114');
    const b = await f.login();
    const ownerB = await (await f.handler(f.post(SESSION, b.cookie), f.env)).json();
    assert.notEqual(ownerA.uid, ownerB.uid);

    const forged = new Request(ORIGIN + SESSION, {
      method: 'POST',
      headers: {
        origin: ORIGIN, 'sec-fetch-site': 'same-origin',
        cookie: a.cookie, 'x-user-id': ownerB.uid,
      },
    });
    assert.deepEqual(await (await f.handler(forged, f.env)).json(), ownerA);
    assert.deepEqual(await (await f.handler(f.post(SESSION, b.cookie), f.env)).json(), ownerB);

    const trustedFetch = f.env.AUTH_GATE.fetch;
    for (const malformed of [
      { uid: ownerB.uid + 'trailing' }, { uid: 'firebase-user' },
      { emailVerified: undefined }, { emailVerified: 'false' },
      { emailVerified: null }, { authenticated: false },
      { rateGatePassed: false }, { fenceEpoch: 0 },
      { healthConsentRevision: -1 }, { sessionHash: 'untrusted' },
    ]) {
      const env = { ...f.env, AUTH_GATE: {
        fetch: async request => {
          const granted = await trustedFetch(request);
          assert.equal(granted.status, 200);
          return Response.json({ ...await granted.json(), ...malformed });
        },
      } };
      const response = await f.handler(f.post(SESSION, a.cookie), env);
      assert.equal(response.status, 503);
      assert.deepEqual(await response.json(), { error: 'unavailable' });
      assert.equal(response.headers.get('Cache-Control'), 'no-store');
    }
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 2);
  } finally { f.close(); }
});

void test('native empty form POST can initiate OAuth without allowing a body or forged length', async () => {
  const f = await fixture();
  try {
    const form = f.post(START, '', '', { body: '' });
    assert.notEqual(form.body, null);
    assert.equal(form.headers.get('content-type'), 'text/plain;charset=UTF-8');
    const response = await f.handler(form, f.env);
    assert.equal(response.status, 303);
    assert.equal(new URL(response.headers.get('Location')).pathname, '/oauth2/auth');
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 1);

    assert.equal((await f.handler(f.post(START, '', '', { body: 'attacker=1' }), f.env)).status, 403);
    const forged = new Request(ORIGIN + START, {
      method: 'POST',
      headers: {
        origin: ORIGIN, 'sec-fetch-site': 'same-origin',
        'content-type': 'application/x-www-form-urlencoded',
        'content-length': '0',
      },
      body: 'x',
    });
    assert.equal((await f.handler(forged, f.env)).status, 403);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 1);
  } finally { f.close(); }
});

void test('browser zero-byte POST streams verify sessions and logout without accepting input', async () => {
  const f = await fixture();
  try {
    const through = request => routeCandidateFirstPartyApi(request, {
      APP_ORIGIN: ORIGIN,
      KINDE_HTTP: { fetch: request => f.handler(request, f.env) },
    });
    // Chromium/Workers may expose an empty stream even for Content-Length: 0.
    const browserPost = (path, cookie = '', csrf = '', payload = '') =>
      new Request(ORIGIN + path, {
        method: 'POST',
        headers: {
          origin: ORIGIN, 'sec-fetch-site': 'same-origin',
          'content-length': '0', cookie, 'x-csrf-token': csrf,
        },
        body: new ReadableStream({
          start(controller) {
            if (payload) controller.enqueue(new TextEncoder().encode(payload));
            controller.close();
          },
        }),
        duplex: 'half',
      });

    const absent = await through(browserPost(SESSION));
    assert.equal(absent.status, 401);
    assert.deepEqual(await absent.json(), { error: 'unauthorized' });

    const login = await f.login();
    const verified = await through(browserPost(SESSION, login.cookie));
    assert.equal(verified.status, 200);
    assert.equal((await verified.json()).authenticated, true);

    const forged = await through(browserPost(SESSION, login.cookie, '', 'injected=1'));
    assert.equal(forged.status, 403);
    assert.deepEqual(await forged.json(), { error: 'origin-or-input-rejected' });

    const loggedOut = await through(browserPost(LOGOUT, login.cookie, login.csrf));
    assert.equal(loggedOut.status, 200);
    assert.equal((await through(browserPost(SESSION, login.cookie))).status, 401);
  } finally { f.close(); }
});

void test('missing cookies, wrong origin, URL aliases and forged headers fail closed', async () => {
  const f = await fixture();
  try {
    assert.equal((await f.handler(f.post(SESSION), f.env)).status, 401);
    assert.equal((await f.handler(f.post(SESSION, '', '', { origin: 'https://attacker.invalid' }), f.env)).status, 403);
    assert.equal((await f.handler(f.post(START, '', '', { fetchSite: 'cross-site' }), f.env)).status, 403);
    assert.equal((await f.handler(f.post(START, '', '', { url: ORIGIN + START + '?returnTo=https://attacker.invalid' }), f.env)).status, 403);
    assert.equal((await f.handler(f.post(START, '', '', { body: '{}' }), f.env)).status, 403);
    assert.equal((await f.handler(f.post('/api/auth/other'), f.env)).status, 404);
    assert.equal((await f.handler(new Request(ORIGIN + START), f.env)).status, 405);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 0);
    assert.equal(f.calls(), 0);
  } finally { f.close(); }
});

void test('CSRF-bound logout only revokes this D1 session; no device erasure or Kinde SSO claims', async () => {
  const f = await fixture();
  try {
    const login = await f.login();
    assert.equal((await f.handler(f.post(LOGOUT, login.cookie, 'forged'), f.env)).status, 403);
    assert.equal((await f.handler(f.post(SESSION, login.cookie), f.env)).status, 200);
    const result = await f.handler(f.post(LOGOUT, login.cookie, login.csrf), f.env);
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { status: 'signed-out' });
    assert.equal(result.headers.getSetCookie().length, 2);
    assert.ok(result.headers.getSetCookie().every(x => x.includes('Max-Age=0')));
    assert.equal((await f.handler(f.post(SESSION, login.cookie), f.env)).status, 401);
    assert.equal(f.calls(), 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions WHERE revoked_at_ms IS NOT NULL').get().n, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 1);
  } finally { f.close(); }
});

void test('logout remains available when the Kinde provider environment is unavailable', async () => {
  const f = await fixture();
  try {
    const login = await f.login();
    delete f.env.KINDE_CLIENT_SECRET;
    assert.equal((await f.handler(f.post(SESSION, login.cookie), f.env)).status, 200);
    assert.equal((await f.handler(f.post(LOGOUT, login.cookie, login.csrf), f.env)).status, 200);
    assert.equal((await f.handler(f.post(START), f.env)).status, 503);
  } finally { f.close(); }
});

void test('missing trusted service bindings or rate limiter cannot mint a login', async () => {
  const f = await fixture();
  try {
    const missingRate = { ...f.env, AUTH_RATE_LIMITER: undefined };
    assert.equal((await f.handler(f.post(START), missingRate)).status, 503);
    const missingDB = { ...f.env, DB: undefined };
    assert.equal((await f.handler(f.post(START), missingDB)).status, 503);
    const missingGate = { ...f.env, AUTH_GATE: undefined };
    assert.equal((await f.handler(f.post(SESSION), missingGate)).status, 503);
    assert.equal((await f.handler(f.post(LOGOUT), missingGate)).status, 503);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 0);
  } finally { f.close(); }
});

void test('OAuth start and callback require the private authorization service before touching identity state', async () => {
  const f = await fixture();
  try {
    const missingGate = { ...f.env, AUTH_GATE: undefined };
    assert.equal((await f.handler(f.post(START), missingGate)).status, 503);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 0);

    const started = await f.handler(f.post(START), f.env);
    assert.equal(started.status, 303);
    const state = new URL(started.headers.get('location')).searchParams.get('state');
    const browserCookie = started.headers.getSetCookie()[0].split(';')[0];
    const callback = new Request(ORIGIN + CALLBACK + '?code=synthetic-code&state=' + state, {
      headers: { cookie: browserCookie },
    });
    assert.equal((await f.handler(callback, missingGate)).status, 503);
    assert.equal(f.calls(), 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 0);
  } finally { f.close(); }
});

void test('login abuse limiter rejects before OAuth state creation or token exchange', async () => {
  const f = await fixture();
  try {
    f.setRate(false);
    assert.equal((await f.handler(f.post(START), f.env)).status, 429);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 0);
    assert.equal(f.calls(), 0);
  } finally { f.close(); }
});

void test('CF-08 callback cannot exchange a provider code after Recovery changes during state consumption', async () => {
  const f = await fixture();
  try {
    f.env.CF08_IDENTITY_RECOVERY_FENCE = 'enabled';
    f.env.CF06_RECOVERY_GENERATION = '2';
    const started = await f.handler(f.post(START), f.env);
    assert.equal(started.status, 303);
    const url = new URL(started.headers.get('Location'));
    const browser = started.headers.getSetCookie()[0].split(';')[0];
    f.setNonce(url.searchParams.get('nonce'));
    const callback = new Request(ORIGIN + CALLBACK + '?code=synthetic-generation-race&state='
      + url.searchParams.get('state'), { headers: { cookie: browser } });
    const recovery = f.env.RECOVERY_DB;
    let reads = 0;
    f.env.RECOVERY_DB = {
      withSession(mode) {
        const db = recovery.withSession(mode);
        return { prepare(sql) {
          const stmt = db.prepare(sql);
          if (!sql.includes('SELECT mode, generation FROM recovery_control')) return stmt;
          return { async first() {
            if (++reads === 2) {
              assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 0);
              recovery.sqlite.exec("UPDATE recovery_control SET mode='sealed',generation=3");
              recovery.sqlite.exec("UPDATE recovery_control SET mode='open',generation=4");
            }
            return stmt.first();
          } };
        } };
      },
    };
    const denied = await f.handler(callback, f.env);
    assert.equal(reads, 2);
    assert.equal(denied.status, 503);
    assert.equal(denied.headers.getSetCookie().length, 0);
    assert.equal(f.calls(), 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 0);
    f.env.RECOVERY_DB = recovery;
    f.env.CF06_RECOVERY_GENERATION = '4';
    assert.equal((await f.handler(callback, f.env)).status, 400);
    await f.login();
    assert.equal(f.calls(), 1);
  } finally { f.close(); }
});

void test('CF-08 arming identity Recovery does not redeem OAuth state created in inert mode', async () => {
  const f = await fixture();
  try {
    const started = await f.handler(f.post(START), f.env);
    assert.equal(started.status, 303);
    const url = new URL(started.headers.get('Location'));
    const browser = started.headers.getSetCookie()[0].split(';')[0];
    f.setNonce(url.searchParams.get('nonce'));
    f.env.CF08_IDENTITY_RECOVERY_FENCE = 'enabled';
    f.env.CF06_RECOVERY_GENERATION = '2';
    const callback = new Request(ORIGIN + CALLBACK + '?code=synthetic-inert-state&state='
      + url.searchParams.get('state'), { headers: { cookie: browser } });
    assert.equal((await f.handler(callback, f.env)).status, 400);
    assert.equal(f.calls(), 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 0);
    await f.login();
    assert.equal(f.calls(), 1);
  } finally { f.close(); }
});
