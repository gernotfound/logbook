import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { applyCurrentD1RecoverySchema } from './current-d1-schema.mjs';
import { invalidateFixtureCredentials } from './cold-credential-fixture.mjs';
import { consumeKindeDeletionAttempt, saveKindeDeletionAttempt } from '../../cloudflare/auth/kinde-deletion-attempts.mjs';
import { createKindeOAuthFlow } from '../../cloudflare/auth/kinde-oauth-flow.mjs';
import { appOrigin, createKindeOAuthFixture as fixture } from './kinde-oauth-flow-fixture.mjs';

void test('signup uses hosted Kinde create screen with the same browser-bound OAuth protections', async () => {
  const f = await fixture();
  try {
    const registration = await f.start('', 'register');
    assert.equal(registration.auth.searchParams.get('prompt'), 'create');
    assert.equal(registration.auth.searchParams.get('max_age'), null);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 1);
    assert.equal((await f.oauth.complete(f.db, f.callback(registration, 'registered'))).status, 303);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 1);
    assert.equal((await f.oauth.complete(f.db, f.callback(registration, 'registered'))).status, 400);
    for (const path of ['/api/auth/kinde/register?next=/', '/api/auth/kinde/register?prompt=none']) {
      const attempted = new Request(appOrigin + path, { method: 'POST',
        headers: { origin: appOrigin, 'sec-fetch-site': 'same-origin' } });
      assert.equal((await f.oauth.start(f.db, attempted)).status, 403);
    }
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 0);
  } finally { f.close(); }
});

void test('origin mismatch, unavailable rate gate and malformed request fail without D1 writes', async () => {
  const f = await fixture();
  try {
    f.setRate(false);
    assert.equal((await f.oauth.start(f.db, f.startRequest())).status, 429);
    f.setRate(true);
    assert.equal((await f.oauth.start(f.db, new Request(appOrigin + '/api/auth/kinde/start',
      { method: 'POST', headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' } }))).status, 403);
    assert.equal((await f.oauth.start(f.db, new Request(appOrigin + '/api/auth/kinde/start',
      { method: 'GET' }))).status, 403);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 0);
  } finally { f.close(); }
});

void test('ambiguous state consumption fails closed before token exchange', async () => {
  const f = await fixture();
  try {
    const a = await f.start();
    const broken = {
      withSession() {
        return { prepare: () => ({ bind: () => ({
          first: async () => { throw new Error('synthetic lost D1 reply'); },
        }) }) };
      },
    };
    assert.equal((await f.oauth.complete(broken, f.callback(a))).status, 503);
    assert.equal(f.calls(), 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 0);
  } finally { f.close(); }
});

void test('misconfiguration and missing rate gate fail before creating an issuer', async () => {
  const f = await fixture();
  try {
    assert.throws(() => createKindeOAuthFlow({ ...f.config, clientSecret: '' },
      { rateLimit: async () => true }), TypeError);
    assert.throws(() => createKindeOAuthFlow({ ...f.config, appOrigin: 'http://candidate.invalid' },
      { rateLimit: async () => true }), TypeError);
    assert.throws(() => createKindeOAuthFlow(f.config), TypeError);
  } finally { f.close(); }
});


void test('expired attempts are pruned in bounded batches before storing new state', async () => {
  const f = await fixture();
  try {
    const attempt = await f.start();
    f.sqlite.exec('UPDATE auth_oauth_attempts SET issued_at_ms = 1, expires_at_ms = 2');
    const next = await f.start(attempt.cookie);
    assert.notEqual(next.state, attempt.state);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts WHERE expires_at_ms = 2').get().n, 0);
  } finally { f.close(); }
});


void test('callback rate limiter rejects a valid bound state before D1 without consuming it', async () => {
  const f = await fixture();
  try {
    const a = await f.start();
    f.setRate(false);
    assert.equal((await f.oauth.complete(f.db, f.callback(a))).status, 429);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 1);
    assert.equal(f.calls(), 0);
    f.setRate(true);
    assert.equal((await f.oauth.complete(f.db, f.callback(a))).status, 303);
  } finally { f.close(); }
});


void test('OAuth state expiry pruning removes at most 16 per start and preserves live browser attempts', async () => {
  const f = await fixture();
  try {
    const live = await f.start();
    const expiredHashes = [];
    for (let index = 0; index < 20; index += 1) {
      const attempt = await f.start(live.cookie);
      expiredHashes.push(createHash('sha256').update(attempt.state).digest('hex'));
    }
    const expire = f.sqlite.prepare(
      'UPDATE auth_oauth_attempts SET issued_at_ms=1, expires_at_ms=2 WHERE state_hash=?'
    );
    for (const hash of expiredHashes) assert.equal(expire.run(hash).changes, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts WHERE expires_at_ms=2').get().n, 20);
    const firstSweep = await f.start(live.cookie);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts WHERE expires_at_ms=2').get().n, 4);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 6);

    const nextSweep = await f.start(live.cookie);
    assert.notEqual(firstSweep.state, nextSweep.state);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts WHERE expires_at_ms=2').get().n, 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 3);

    const successful = await f.oauth.complete(f.db, f.callback(live, 'preserved-live-attempt'));
    assert.equal(successful.status, 303);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 1);
    assert.equal((await f.oauth.complete(f.db, f.callback(live, 'preserved-live-attempt'))).status, 400);
    assert.equal(f.calls(), 1);
  } finally { f.close(); }
});

void test('guest import cannot start through existing-account login or mint a bound session for an existing LogBook principal', async () => {
  const f = await fixture();
  try {
    const intent = 'f'.repeat(32);
    const login = f.startRequest();
    const headers = new Headers(login.headers);
    headers.set('accept', 'application/json');
    headers.set('x-logbook-guest-transfer-intent', intent);
    const rejected = await f.oauth.start(f.db, new Request(login, { headers }));
    assert.equal(rejected.status, 400);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 0);

    const previous = await f.start();
    assert.equal((await f.oauth.complete(f.db, f.callback(previous, 'existing-login'))).status, 303);
    const previousSession = f.sqlite.prepare('SELECT token_hash FROM auth_sessions').get().token_hash;
    const signup = f.startRequest('', 'register');
    const guestHeaders = new Headers(signup.headers);
    guestHeaders.set('accept', 'application/json');
    guestHeaders.set('x-logbook-guest-transfer-intent', intent);
    const started = await f.oauth.start(f.db, new Request(signup, { headers: guestHeaders }));
    assert.equal(started.status, 200);
    const hosted = new URL((await started.json()).authorizationUrl);
    assert.equal(hosted.searchParams.get('prompt'), 'create');
    const attempt = { state: hosted.searchParams.get('state'),
      nonce: hosted.searchParams.get('nonce'),
      cookie: started.headers.getSetCookie()[0].split(';')[0] };
    const response = await f.oauth.complete(f.db, f.callback(attempt, 'existing-guest-signup'));
    assert.equal(response.status, 503);
    assert.equal(response.headers.has('set-cookie'), false);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 1);
    assert.equal(f.sqlite.prepare('SELECT token_hash FROM auth_sessions').get().token_hash,
      previousSession);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 0);
    // Standard account login is unaffected by the guest-only restriction.
    const normal = await f.start();
    assert.equal((await f.oauth.complete(f.db, f.callback(normal, 'ordinary-login'))).status, 303);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 2);
  } finally { f.close(); }
});

void test('concurrent guest registrations for the same verified Kinde identity admit only one new LogBook owner', async () => {
  const f = await fixture();
  try {
    async function begin(id) {
      const req = f.startRequest('', 'register');
      const headers = new Headers(req.headers);
      headers.set('accept', 'application/json');
      headers.set('x-logbook-guest-transfer-intent', id);
      const response = await f.oauth.start(f.db, new Request(req, { headers }));
      assert.equal(response.status, 200);
      const url = new URL((await response.json()).authorizationUrl);
      return { cookie: response.headers.getSetCookie()[0].split(';')[0],
        state: url.searchParams.get('state'), nonce: url.searchParams.get('nonce') };
    }
    const a = await begin('a'.repeat(32));
    const b = await begin('b'.repeat(32));
    const [first, second] = await Promise.all([
      f.oauth.complete(f.db, f.callback(a, 'guest-registrant-a')),
      f.oauth.complete(f.db, f.callback(b, 'guest-registrant-b')),
    ]);
    assert.deepEqual([first.status, second.status].sort(), [303, 503]);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions WHERE guest_transfer_hash IS NOT NULL').get().n, 1);
  } finally { f.close(); }
});

void test('guest OAuth witness lives only on the verified callback session', async () => {
  const f = await fixture();
  try {
    const id = 'a'.repeat(32);
    const req = f.startRequest('', 'register');
    const headers = new Headers(req.headers);
    headers.set('accept', 'application/json');
    headers.set('x-logbook-guest-transfer-intent', id);
    const started = await f.oauth.start(f.db, new Request(req, { headers }));
    assert.equal(started.status, 200);
    assert.equal(started.headers.get('Cache-Control'), 'no-store');
    assert.equal(started.headers.has('Location'), false);
    const auth = new URL((await started.json()).authorizationUrl);
    const expected = createHash('sha256').update('TheLogBook:CF03:new-principal-guest:v2:' + id).digest('hex');
    assert.equal(f.sqlite.prepare('SELECT guest_transfer_hash FROM auth_oauth_attempts').get().guest_transfer_hash,
      expected);
    assert.notEqual(expected, createHash('sha256').update(
      'TheLogBook:CF03:guest-transfer:v1:' + id).digest('hex'));
    const attempt = { state: auth.searchParams.get('state'), nonce: auth.searchParams.get('nonce'),
      cookie: started.headers.getSetCookie()[0].split(';')[0] };
    const accepted = await f.oauth.complete(f.db, f.callback(attempt, 'guest-confirmed'));
    assert.equal(accepted.status, 303);
    assert.equal(accepted.headers.getSetCookie().length, 2);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 0);
    assert.equal(f.sqlite.prepare('SELECT guest_transfer_hash FROM auth_sessions').get().guest_transfer_hash,
      expected);
    assert.equal((await f.oauth.complete(f.db, f.callback(attempt, 'guest-confirmed'))).status, 400);
    const regular = await f.start();
    assert.equal((await f.oauth.complete(f.db, f.callback(regular, 'regular-confirmed'))).status, 303);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions WHERE guest_transfer_hash IS NULL').get().n, 1);
  } finally { f.close(); }
});

void test('guest OAuth malformed ID and foreign guest intent fail closed with no new session cookie', async () => {
  const f = await fixture();
  try {
    for (const id of ['bad', 'A'.repeat(32), 'a'.repeat(33)]) {
      const req = f.startRequest();
      const headers = new Headers(req.headers);
      headers.set('accept', 'application/json');
      headers.set('x-logbook-guest-transfer-intent', id);
      assert.equal((await f.oauth.start(f.db, new Request(req, { headers }))).status, 400);
    }
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 0);
    async function begin(intent = 'b'.repeat(32)) {
      const req = f.startRequest('', 'register');
      const headers = new Headers(req.headers);
      headers.set('accept', 'application/json');
      headers.set('x-logbook-guest-transfer-intent', intent);
      const response = await f.oauth.start(f.db, new Request(req, { headers }));
      assert.equal(response.status, 200);
      const url = new URL((await response.json()).authorizationUrl);
      return { cookie: response.headers.getSetCookie()[0].split(';')[0],
        state: url.searchParams.get('state'), nonce: url.searchParams.get('nonce') };
    }
    const first = await begin();
    assert.equal((await f.oauth.complete(f.db, f.callback(first, 'first-bind'))).status, 303);
    const initialHash = f.sqlite.prepare('SELECT token_hash FROM auth_sessions').get().token_hash;
    const second = await begin('c'.repeat(32));
    const denied = await f.oauth.complete(f.db, f.callback(second, 'second-bind'));
    assert.equal(denied.status, 503);
    assert.equal(denied.headers.has('set-cookie'), false);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 1);
    assert.equal(f.sqlite.prepare('SELECT token_hash FROM auth_sessions').get().token_hash, initialHash);
  } finally { f.close(); }
});

void test('REST-4 offline invalidation discards restored OAuth state and denies old sessions without touching identity or durable witnesses', async () => {
  const f = await fixture();
  const recovery = new DatabaseSync(':memory:');
  try {
    applyCurrentD1RecoverySchema(recovery);
    const first = await f.start();
    assert.equal((await f.oauth.complete(f.db, f.callback(first, 'before-restore'))).status, 303);
    const live = await f.start();
    const session = f.sqlite.prepare('SELECT * FROM auth_sessions').get();
    const attempt = { uid: session.uid, authEpoch: session.auth_epoch, sessionHash: session.token_hash,
      stateHash: 'a'.repeat(64), browserHash: 'b'.repeat(64),
      verifier: 'A'.repeat(43), nonce: 'B'.repeat(42) + 'A' };
    assert.equal(await saveKindeDeletionAttempt(f.db, attempt), true);
    const principals = f.sqlite.prepare('SELECT * FROM auth_principals').all();
    assert.throws(() => invalidateFixtureCredentials(f.sqlite, recovery, 2));
    assert.equal(f.sqlite.prepare('SELECT revoked_at_ms FROM auth_sessions').get().revoked_at_ms, null);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_deletion_oauth_attempts').get().n, 1);
    const result = invalidateFixtureCredentials(f.sqlite, recovery, 1);
    assert.deepEqual(result, { result: 'offline-historical-credentials-invalidated-only',
      operationalReadiness: 'not-attested', sessions: 1, loginAttempts: 1, deletionAttempts: 1 });
    const after = f.sqlite.prepare('SELECT * FROM auth_sessions').get();
    assert.ok(after.revoked_at_ms >= after.issued_at_ms);
    assert.deepEqual({ ...after, revoked_at_ms: null }, { ...session });
    assert.deepEqual(f.sqlite.prepare('SELECT * FROM auth_principals').all(), principals);
    assert.equal((await f.oauth.complete(f.db, f.callback(live, 'restored-old-state'))).status, 400);
    assert.equal(await consumeKindeDeletionAttempt(f.db, attempt), null);
    assert.equal(f.calls(), 1, 'no token exchange from historical login state');
    assert.equal(invalidateFixtureCredentials(f.sqlite, recovery, 1).sessions, 0);
    const fresh = await f.start();
    assert.equal((await f.oauth.complete(f.db, f.callback(fresh, 'fresh-after-restore'))).status, 303);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions WHERE revoked_at_ms IS NULL').get().n, 1);
    assert.equal(f.sqlite.prepare('SELECT revoked_at_ms FROM auth_sessions WHERE token_hash=?').get(session.token_hash).revoked_at_ms, after.revoked_at_ms);
  } finally { recovery.close(); f.close(); }
});

void test('REST-4 offline credential invalidation rejects unexpected schema and open registry before mutation', async () => {
  const f = await fixture();
  const recovery = new DatabaseSync(':memory:');
  try {
    applyCurrentD1RecoverySchema(recovery);
    await f.start();
    recovery.exec("UPDATE recovery_control SET mode='open',generation=2 WHERE singleton=1");
    assert.throws(() => invalidateFixtureCredentials(f.sqlite, recovery, 2));
    recovery.exec("UPDATE recovery_control SET mode='sealed',generation=3 WHERE singleton=1");
    f.sqlite.exec("CREATE TRIGGER unexpected_oauth_delete BEFORE DELETE ON auth_oauth_attempts BEGIN SELECT RAISE(ABORT,'unexpected'); END");
    assert.throws(() => invalidateFixtureCredentials(f.sqlite, recovery, 3));
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 1);
    f.sqlite.exec('DROP TRIGGER unexpected_oauth_delete');
    assert.equal(invalidateFixtureCredentials(f.sqlite, recovery, 3).loginAttempts, 1);
  } finally { recovery.close(); f.close(); }
});

void test('PWA destinations are bound to each consumed login state, never to the browser or a return URL', async () => {
  const f = await fixture();
  try {
    const training = await f.start('', 'login', '?tab=training');
    const nutrition = await f.start(training.cookie, 'register', '?tab=nutrition');
    assert.match(training.state, /^[A-Za-z0-9_-]{43}\.training$/);
    assert.match(nutrition.state, /^[A-Za-z0-9_-]{43}\.nutrition$/);
    assert.equal(nutrition.cookie, training.cookie);
    const changed = { ...training, state: training.state.replace('.training', '.nutrition') };
    const stripped = { ...training, state: training.state.split('.')[0] };
    for (const attempt of [changed, stripped]) {
      assert.equal((await f.oauth.complete(f.db, f.callback(attempt))).status, 400);
    }
    const wrongCookie = await f.start();
    assert.equal((await f.oauth.complete(f.db, f.callback(training, 'foreign', wrongCookie.cookie))).status, 400);
    const callback = f.callback(training);
    assert.equal((await f.oauth.complete(f.db, new Request(callback.url + '&tab=nutrition', { headers: callback.headers }))).status, 400);
    assert.equal(f.calls(), 0);
    for (const [attempt, tab] of [[nutrition, 'nutrition'], [training, 'training']]) {
      const completed = await f.oauth.complete(f.db, f.callback(attempt, 'code-' + tab));
      assert.equal(completed.status, 303);
      assert.equal(completed.headers.get('Location'), appOrigin + '/?tab=' + tab);
      assert.equal((await f.oauth.complete(f.db, f.callback(attempt))).status, 400);
    }
    assert.equal(f.calls(), 2);
    const ordinary = await f.oauth.complete(f.db, f.callback(wrongCookie, 'ordinary'));
    assert.equal(ordinary.status, 303);
    assert.equal(ordinary.headers.get('Location'), appOrigin + '/');
    const cancelled = await f.start('', 'login', '?tab=training');
    const url = appOrigin + '/api/auth/kinde/callback?' + new URLSearchParams({ state: cancelled.state, error: 'access_denied' });
    const denied = await f.oauth.complete(f.db, new Request(url, { headers: { cookie: cancelled.cookie } }));
    assert.equal(denied.status, 401);
    assert.equal(denied.headers.get('Location'), null);
    assert.equal(denied.headers.get('Set-Cookie'), null);
    assert.equal((await f.oauth.complete(f.db, f.callback(cancelled))).status, 400);
    assert.equal(f.calls(), 3);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 0);
  } finally { f.close(); }
});

void test('a login with another account asks Kinde for credentials again and completes normally', async () => {
  const f = await fixture();
  try {
    const started = await f.oauth.start(f.db, f.startRequest('', 'login', '?account=other'));
    assert.equal(started.status, 303);
    const hosted = new URL(started.headers.get('Location')).searchParams;
    assert.equal(hosted.get('prompt'), 'login');
    assert.equal(hosted.get('max_age'), '0');
    assert.match(hosted.get('state'), /^[A-Za-z0-9_-]{43}$/);
    assert.equal((await f.oauth.start(f.db, f.startRequest('', 'register', '?account=other'))).status, 403);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 1);
  } finally { f.close(); }
});

void test('only canonical PWA destinations on ordinary OAuth starts are accepted', async () => {
  const f = await fixture();
  try {
    for (const search of ['?account=other&tab=training', '?account=altro', '?tab=home', '?tab=training&tab=nutrition', '?tab=%74raining', '?tab=training&next=/', '?tab=https://evil.invalid', '?next=/?tab=training']) {
      assert.equal((await f.oauth.start(f.db, f.startRequest('', 'login', search))).status, 403);
    }
    const guest = f.startRequest('', 'register', '?tab=training');
    const headers = new Headers(guest.headers);
    headers.set('x-logbook-guest-transfer-intent', 'a'.repeat(32));
    headers.set('accept', 'application/json');
    assert.equal((await f.oauth.start(f.db, new Request(guest, { headers }))).status, 403);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 0);
    assert.equal(f.calls(), 0);
  } finally { f.close(); }
});
