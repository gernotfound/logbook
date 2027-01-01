import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import frontend from '../../cloudflare/auth-proxy.mjs';
import { candidateApiRoutePolicy } from '../../cloudflare/api-route-policy.mjs';
import { fixture, ORIGIN, ISSUER, SESSION } from './kinde-http-worker-fixture.mjs';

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

export function registerManualDeletionHttpTests() {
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
      f.env.CF08_IDENTITY_RECOVERY_FENCE = 'enabled';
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
      f.env.CF08_IDENTITY_RECOVERY_FENCE = 'enabled';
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
      f.env.CF08_IDENTITY_RECOVERY_FENCE = 'enabled';
      const started = await beginManualDeletion(f, login);
      assert.equal((await readDeletionStatus(f, started.receiptCookie)).status, 404);
      const callback = manualDeletionCallback(f, login, started);
      const result = await f.handler(callback, f.env);
      assert.equal(result.status, 200);
      assert.match(await result.text(), /salvati online è iniziata/);
      assert.equal(result.headers.getSetCookie().some(cookie => cookie.startsWith('__Host-logbook_session=')
        || cookie.startsWith('__Host-logbook_csrf=')), false,
      'a deletion response must not clear cookies that a later login may already have replaced');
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
      f.env.CF08_IDENTITY_RECOVERY_FENCE = 'enabled';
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
      assert.match(accepted.headers.get('content-security-policy'), /style-src 'unsafe-inline'/);
      const page = await accepted.text();
      assert.match(page, /<h1>Stiamo eliminando il tuo account<\/h1>/);
      assert.doesNotMatch(page, /stat[oi] eliminat/);
      assert.match(page, /color-scheme: dark/);
      assert.match(page, /href="\/"[^>]*>Torna a TheLogBook/);
      assert.equal(accepted.headers.getSetCookie().some(cookie => cookie.startsWith('__Host-logbook_session=')
        || cookie.startsWith('__Host-logbook_csrf=')), false);
      assert.equal(accepted.headers.getSetCookie().some(cookie => cookie.startsWith('__Host-logbook_delete_oauth=;')), true);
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
      f.env.CF08_IDENTITY_RECOVERY_FENCE = 'enabled';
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
      f.env.CF08_IDENTITY_RECOVERY_FENCE = 'enabled';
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
      const pending = await f.handler(callback, f.env);
      assert.equal(pending.status, 202, 'a recorded decision is not reported as a failed request');
      assert.match(await pending.text(), /salvati online partirà da sola/);
      assert.deepEqual(pending.headers.getSetCookie().map(cookie => cookie.split(';')[0]),
        ['__Host-logbook_delete_oauth=']);
      f.env.RECOVERY_DB.withSession = original;
      assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_intents').get().n, 1);
      assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_requests').get().n, 0);
      const status = await readDeletionStatus(f, started.receiptCookie);
      assert.equal(status.status, 200);
      assert.equal((await status.json()).state, 'recorded');
      assert.equal((await f.handler(f.post(SESSION, login.cookie), f.env)).status, 200);
    } finally { f.close(); }
  });

  void test('a later deletion start keeps the earlier accepted receipt and its status', async () => {
    const f = await fixture();
    try {
      f.env.CF06_DELETION_ENROLLMENT_ENABLED = 'enabled';
      f.env.KINDE_ERASURE_KEY_B64 = Buffer.alloc(32, 77).toString('base64');
      f.env.KINDE_ERASURE_KEY_ID = 'synthetic-v1';
      const firstLogin = await f.login();
      f.env.CF06_MANUAL_DELETION_ENABLED = 'enabled';
      f.env.CF06_RECOVERY_GENERATION = '2';
      f.env.CF08_IDENTITY_RECOVERY_FENCE = 'enabled';
      const first = await beginManualDeletion(f, firstLogin);
      assert.equal((await f.handler(manualDeletionCallback(f, firstLogin, first), f.env)).status, 200);
      assert.equal((await readDeletionStatus(f, first.receiptCookie)).status, 200);

      f.setSubject('kp_synthetic_user_second_account');
      const secondLogin = await f.login();
      const started = await f.handler(f.post(DELETION_START, secondLogin.cookie + '; ' + first.receiptCookie, secondLogin.csrf), f.env);
      assert.equal(started.status, 303);
      const receiptCookie = started.headers.getSetCookie().find(cookie => cookie.startsWith('__Host-logbook_delete_receipt='));
      assert.ok(receiptCookie);
      const kept = receiptCookie.split(';')[0];
      assert.equal(kept.includes(first.receiptCookie.split('=')[1]), true,
        'a later deletion start must keep the earlier receipt capability');
      const firstBinding = createHash('sha256').update(first.receiptCookie.split('=')[1]).digest('hex');
      const earlier = await f.handler(new Request(ORIGIN + DELETION_STATUS, { headers: {
        cookie: kept, origin: ORIGIN, 'sec-fetch-site': 'same-origin',
        'x-logbook-deletion-receipt-binding': firstBinding,
      } }), f.env);
      assert.equal(earlier.status, 200);
      assert.equal((await earlier.json()).state, 'processing');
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
      f.env.CF08_IDENTITY_RECOVERY_FENCE = 'enabled';
      const gate = f.env.AUTH_GATE;
      for (const proof of [null, '4']) {
        f.env.AUTH_GATE = { async fetch(req) {
          const response = await gate.fetch(req);
          assert.equal(response.status, 200);
          if (proof === null) response.headers.delete('x-logbook-private-recovery-generation');
          else response.headers.set('x-logbook-private-recovery-generation', proof);
          return response;
        } };
        assert.equal((await f.handler(f.post(DELETION_START, login.cookie, login.csrf), f.env)).status, 503);
        assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_deletion_oauth_attempts').get().n, 0);
      }
      f.env.AUTH_GATE = gate;
      const started = await beginManualDeletion(f, login);
      const callback = manualDeletionCallback(f, login, started);
      f.env.RECOVERY_DB.sqlite.exec("UPDATE recovery_control SET mode='sealed',generation=3");
      f.env.RECOVERY_DB.sqlite.exec("UPDATE recovery_control SET mode='open',generation=4");
      assert.equal((await f.handler(callback, f.env)).status, 503);
      // A coordinated new pin must not renew the old five-minute attempt.
      f.env.CF06_RECOVERY_GENERATION = '4';
      assert.equal((await f.handler(callback, f.env)).status, 403);
      assert.equal(f.calls(), 1, 'stale state cannot exchange its provider code');
      assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_intents').get().n, 0);
      assert.equal(f.env.RECOVERY_DB.sqlite.prepare('SELECT COUNT(*) AS n FROM recovery_account_erasure_denials').get().n, 0);
      assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_deletion_oauth_attempts').get().n, 1);
      const fresh = await beginManualDeletion(f, login);
      const accepted = await f.handler(manualDeletionCallback(f, login, fresh), f.env);
      assert.equal(accepted.status, 200);
      assert.equal(f.calls(), 2);
      assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_intents').get().n, 1);
      assert.equal(f.env.RECOVERY_DB.sqlite.prepare('SELECT COUNT(*) AS n FROM recovery_account_erasure_denials').get().n, 1);
    } finally { f.close(); }
  });
}
