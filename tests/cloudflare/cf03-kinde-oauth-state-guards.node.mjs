import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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

void test('guest OAuth witness lives only on the verified callback session', async () => {
  const f = await fixture();
  try {
    const id = 'a'.repeat(32);
    const req = f.startRequest();
    const headers = new Headers(req.headers);
    headers.set('accept', 'application/json');
    headers.set('x-logbook-guest-transfer-intent', id);
    const started = await f.oauth.start(f.db, new Request(req, { headers }));
    assert.equal(started.status, 200);
    assert.equal(started.headers.get('Cache-Control'), 'no-store');
    assert.equal(started.headers.has('Location'), false);
    const auth = new URL((await started.json()).authorizationUrl);
    const expected = createHash('sha256').update('TheLogBook:CF03:guest-transfer:v1:' + id).digest('hex');
    assert.equal(f.sqlite.prepare('SELECT guest_transfer_hash FROM auth_oauth_attempts').get().guest_transfer_hash,
      expected);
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

void test('guest OAuth malformed ID and double-binding fail closed with no new session cookie', async () => {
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
    async function begin() {
      const req = f.startRequest();
      const headers = new Headers(req.headers);
      headers.set('accept', 'application/json');
      headers.set('x-logbook-guest-transfer-intent', 'b'.repeat(32));
      const response = await f.oauth.start(f.db, new Request(req, { headers }));
      assert.equal(response.status, 200);
      const url = new URL((await response.json()).authorizationUrl);
      return { cookie: response.headers.getSetCookie()[0].split(';')[0],
        state: url.searchParams.get('state'), nonce: url.searchParams.get('nonce') };
    }
    const first = await begin();
    assert.equal((await f.oauth.complete(f.db, f.callback(first, 'first-bind'))).status, 303);
    const initialHash = f.sqlite.prepare('SELECT token_hash FROM auth_sessions').get().token_hash;
    const second = await begin();
    const denied = await f.oauth.complete(f.db, f.callback(second, 'second-bind'));
    assert.equal(denied.status, 503);
    assert.equal(denied.headers.has('set-cookie'), false);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 1);
    assert.equal(f.sqlite.prepare('SELECT token_hash FROM auth_sessions').get().token_hash, initialHash);
  } finally { f.close(); }
});
