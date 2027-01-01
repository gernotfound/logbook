import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { appOrigin, createKindeOAuthFixture } from './kinde-oauth-flow-fixture.mjs';

async function beginGuest(f, id) {
  const request = f.startRequest('', 'register');
  const headers = new Headers(request.headers);
  headers.set('accept', 'application/json');
  headers.set('x-logbook-guest-transfer-intent', id);
  const started = await f.oauth.start(f.db, new Request(request, { headers }));
  assert.equal(started.status, 200);
  const url = new URL((await started.json()).authorizationUrl);
  assert.equal(url.origin, f.config.issuer);
  assert.equal(url.searchParams.get('prompt'), 'create');
  const cookie = started.headers.getSetCookie()[0].split(';')[0];
  return { state: url.searchParams.get('state'), nonce: url.searchParams.get('nonce'), cookie };
}

void test('guest registration recovers after principal insertion but before session issuance, only with the original intent', async t => {
  const f = await createKindeOAuthFixture();
  t.after(() => f.close());
  const id = 'a'.repeat(32);
  const digest = createHash('sha256')
    .update('TheLogBook:CF03:new-principal-guest:v2:' + id).digest('hex');
  const first = await beginGuest(f, id);
  const failedSessionDb = {
    ...f.db,
    prepare(sql) {
      if (sql.includes('INSERT INTO auth_sessions')) {
        return { bind: () => ({ async first() { throw new Error('injected loss before session commit'); } }) };
      }
      return f.db.prepare(sql);
    },
  };
  const lost = await f.oauth.completeCallback(failedSessionDb, f.callback(first, 'lost-session'));
  assert.equal(lost.status, 503);
  assert.equal(lost.headers.has('Set-Cookie'), false);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 1);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 0);
  assert.equal(f.sqlite.prepare('SELECT guest_transfer_hash FROM kinde_guest_registration_bindings').get().guest_transfer_hash, digest);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 0);

  const unrelated = await beginGuest(f, 'b'.repeat(32));
  const denied = await f.oauth.complete(f.db, f.callback(unrelated, 'wrong-intent'));
  assert.equal(denied.status, 503);
  assert.equal(denied.headers.has('Set-Cookie'), false);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 0);

  const recovered = await beginGuest(f, id);
  const success = await f.oauth.complete(f.db, f.callback(recovered, 'recover-same-intent'));
  assert.equal(success.status, 303);
  assert.equal(success.headers.getSetCookie().length, 2);
  assert.equal(success.headers.get('Location'), appOrigin + '/');
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 1);
  assert.equal(f.sqlite.prepare('SELECT guest_transfer_hash FROM auth_sessions').get().guest_transfer_hash, digest);
  assert.equal((await f.oauth.complete(f.db, f.callback(recovered, 'recover-same-intent'))).status, 400);
});


void test('lost guest registration cookies recover through fresh OIDC, rotating only the original session', async t => {
  const f = await createKindeOAuthFixture();
  t.after(() => f.close());
  const intent = '7'.repeat(32);
  const digest = createHash('sha256')
    .update('TheLogBook:CF03:new-principal-guest:v2:' + intent).digest('hex');
  const first = await beginGuest(f, intent);
  const initial = await f.oauth.complete(f.db, f.callback(first, 'first-ack-cookie-lost'));
  assert.equal(initial.status, 303);
  const firstCookie = initial.headers.getSetCookie()
    .find(cookie => cookie.startsWith('__Host-logbook_session='));
  assert.ok(firstCookie);
  const originalHash = createHash('sha256').update(firstCookie.split(';')[0].split('=')[1]).digest('hex');
  assert.equal(f.sqlite.prepare('SELECT token_hash FROM auth_sessions').get().token_hash, originalHash);

  // The initial Set-Cookie never reached the browser. OAuth starts again
  // with the same device-held intent, NOT with the previous callback state.
  const second = await beginGuest(f, intent);
  const recovered = await f.oauth.complete(f.db, f.callback(second, 'fresh-oidc-cookie-reissue'));
  assert.equal(recovered.status, 303);
  assert.equal(recovered.headers.getSetCookie().length, 2);
  const newCookie = recovered.headers.getSetCookie()
    .find(cookie => cookie.startsWith('__Host-logbook_session='));
  assert.ok(newCookie);
  const newHash = createHash('sha256').update(newCookie.split(';')[0].split('=')[1]).digest('hex');
  assert.notEqual(newHash, originalHash);
  const persistedSessions = f.sqlite.prepare(
    'SELECT token_hash, guest_transfer_hash FROM auth_sessions').all();
  assert.equal(persistedSessions.length, 1, 'no second guest session may be issued');
  assert.equal(persistedSessions[0].token_hash, newHash, 'old cookie must be invalid');
  assert.equal(persistedSessions[0].guest_transfer_hash, digest);

  const third = await beginGuest(f, '8'.repeat(32));
  const otherIntent = await f.oauth.complete(f.db, f.callback(third, 'wrong-intent-after-rotation'));
  assert.equal(otherIntent.status, 503);
  assert.equal(otherIntent.headers.has('Set-Cookie'), false);
  assert.equal(f.sqlite.prepare('SELECT token_hash FROM auth_sessions').get().token_hash, newHash);
});

void test('revoked or expired guest session cannot be resurrected by another Kinde callback', async t => {
  for (const reason of ['revoked', 'expired']) {
    await t.test(reason, async t => {
      const f = await createKindeOAuthFixture();
      t.after(() => f.close());
      const intent = '9'.repeat(32);
      const first = await beginGuest(f, intent);
      assert.equal((await f.oauth.complete(f.db, f.callback(first, reason + '-first'))).status, 303);
      const originalHash = f.sqlite.prepare('SELECT token_hash FROM auth_sessions').get().token_hash;
      if (reason === 'revoked') {
        f.sqlite.exec('UPDATE auth_sessions SET revoked_at_ms = MAX(issued_at_ms, CAST(strftime(\'%s\', \'now\') AS INTEGER)*1000)');
      } else {
        f.sqlite.exec('UPDATE auth_sessions SET issued_at_ms = issued_at_ms - 10000000, idle_expires_at_ms = issued_at_ms - 9999999');
      }
      const again = await beginGuest(f, intent);
      const denied = await f.oauth.complete(f.db, f.callback(again, reason + '-retry'));
      assert.equal(denied.status, 503);
      assert.equal(denied.headers.has('Set-Cookie'), false);
      assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS count FROM auth_sessions').get().count, 1);
      assert.equal(f.sqlite.prepare('SELECT token_hash FROM auth_sessions').get().token_hash, originalHash);
    });
  }
});


void test('guest cookie recovery rejects a session that changed owner or authentication epoch', async t => {
  for (const change of ['owner', 'epoch']) {
    await t.test(change, async t => {
      const f = await createKindeOAuthFixture();
      t.after(() => f.close());
      const intent = '5'.repeat(32);
      const first = await beginGuest(f, intent);
      assert.equal((await f.oauth.complete(f.db, f.callback(first, change + '-issued'))).status, 303);
      const tokenHash = f.sqlite.prepare('SELECT token_hash FROM auth_sessions').get().token_hash;
      if (change === 'owner') {
        const otherUid = 'k_' + 'y'.repeat(43);
        f.sqlite.prepare("INSERT INTO auth_principals(uid,status,verified_at_ms,auth_epoch) VALUES (?,'active',?,1)")
          .run(otherUid, Date.now());
        assert.throws(() => f.sqlite.prepare('UPDATE auth_sessions SET uid = ?').run(otherUid), /auth-session-replacement-fence/);
        // Insert an incompatible epoch instead: ownership is now immutable at SQL boundary.
        f.sqlite.exec('UPDATE auth_sessions SET auth_epoch = 2');
      } else {
        f.sqlite.exec('UPDATE auth_sessions SET auth_epoch = 2');
      }
      const retry = await beginGuest(f, intent);
      const denied = await f.oauth.complete(f.db, f.callback(retry, change + '-retry'));
      assert.equal(denied.status, 503);
      assert.equal(denied.headers.has('Set-Cookie'), false);
      assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 1);
      assert.equal(f.sqlite.prepare('SELECT token_hash FROM auth_sessions').get().token_hash, tokenHash);
    });
  }
});

void test('lost D1 batch ACK is recovered using primary readback, without minting a new LogBook identity', async t => {
  const f = await createKindeOAuthFixture();
  t.after(() => f.close());
  const intent = 'c'.repeat(32);
  const first = await beginGuest(f, intent);
  const lostBatchAck = {
    ...f.db,
    async batch(statements) {
      await f.db.batch(statements);
      throw new Error('injected transport loss after D1 commit');
    },
  };
  const ambiguous = await f.oauth.complete(lostBatchAck, f.callback(first, 'lost-batch-ack'));
  assert.equal(ambiguous.status, 503);
  assert.equal(ambiguous.headers.has('Set-Cookie'), false);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 1);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_guest_registration_bindings').get().n, 1);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 0);

  const retry = await beginGuest(f, intent);
  assert.equal((await f.oauth.complete(f.db, f.callback(retry, 'batch-ack-retry'))).status, 303);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_guest_registration_bindings').get().n, 1);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 1);
});

void test('failed erasure enrollment retains the same immutable guest admission for verified retry', async t => {
  const f = await createKindeOAuthFixture();
  t.after(() => f.close());
  const id = 'd'.repeat(32);
  const first = await beginGuest(f, id);
  let attempts = 0;
  const failing = f.createOAuth({
    ensureErasureTarget: async () => { attempts++; throw new Error('synthetic erasure target unavailable'); },
  });
  const denied = await failing.complete(f.db, f.callback(first, 'failed-enrollment'));
  assert.equal(denied.status, 503);
  assert.equal(denied.headers.has('Set-Cookie'), false);
  assert.equal(attempts, 1);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 1);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 0);

  const retry = await beginGuest(f, id);
  const success = f.createOAuth({
    ensureErasureTarget: async (db, identity) => {
      attempts++;
      assert.equal(identity.authEpoch, 1);
      assert.equal(identity.subject, 'kp_verified_test_12345');
      assert.equal(identity.uid, f.sqlite.prepare('SELECT uid FROM auth_principals').get().uid);
    },
  });
  assert.equal((await success.complete(f.db, f.callback(retry, 'enrollment-retry'))).status, 303);
  assert.equal(attempts, 2);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 1);
});

void test('atomic batch rolls back a new principal on conflicting immutable guest intent', async t => {
  const f = await createKindeOAuthFixture();
  t.after(() => f.close());
  const id = 'e'.repeat(32);
  const hash = createHash('sha256')
    .update('TheLogBook:CF03:new-principal-guest:v2:' + id).digest('hex');
  const otherUid = 'k_' + 'z'.repeat(43);
  f.sqlite.exec('BEGIN IMMEDIATE');
  f.sqlite.prepare('INSERT INTO kinde_guest_registration_bindings(uid,guest_transfer_hash) VALUES (?,?)')
    .run(otherUid, hash);
  f.sqlite.prepare("INSERT INTO auth_principals(uid,status,verified_at_ms,auth_epoch) VALUES (?,'active',?,1)")
    .run(otherUid, Date.now());
  f.sqlite.exec('COMMIT');
  const original = await beginGuest(f, id);
  const denied = await f.oauth.complete(f.db, f.callback(original, 'colliding-intent'));
  assert.equal(denied.status, 503);
  assert.equal(denied.headers.has('Set-Cookie'), false);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 1,
    'new principal insertion must roll back with conflicting admission');
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 0);
  assert.equal(f.sqlite.prepare('SELECT uid FROM kinde_guest_registration_bindings').get().uid, otherUid);
});

void test('disabled or epoch-rotated principal cannot resume its original guest registration', async t => {
  const f = await createKindeOAuthFixture();
  t.after(() => f.close());
  const id = 'f'.repeat(32);
  const start = await beginGuest(f, id);
  const noSession = { ...f.db, prepare(sql) {
    if (sql.includes('INSERT INTO auth_sessions')) {
      return { bind: () => ({ async first() { throw new Error('synthetic session outage'); } }) };
    }
    return f.db.prepare(sql);
  } };
  assert.equal((await f.oauth.completeCallback(noSession, f.callback(start, 'no-session-before-disable'))).status, 503);
  f.sqlite.exec("UPDATE auth_principals SET status='disabled', auth_epoch=auth_epoch+1");
  const later = await beginGuest(f, id);
  const denied = await f.oauth.complete(f.db, f.callback(later, 'disabled-retry'));
  assert.equal(denied.status, 503);
  assert.equal(denied.headers.has('Set-Cookie'), false);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 0);
});

void test('superseded guest registration can recover only through fresh proof of its original intent', async t => {
  const f = await createKindeOAuthFixture();
  t.after(() => f.close());
  const intent = '3'.repeat(32);
  const started = await beginGuest(f, intent);
  assert.equal((await f.oauth.complete(f.db, f.callback(started, 'guest-original'))).status, 303);
  const original = f.sqlite.prepare('SELECT token_hash FROM auth_sessions').get().token_hash;
  const ordinary = await f.start();
  assert.equal((await f.oauth.complete(f.db, f.callback(ordinary, 'ordinary-replacement'))).status, 303);
  const current = f.sqlite.prepare('SELECT token_hash FROM auth_sessions WHERE revoked_at_ms IS NULL').get().token_hash;
  assert.notEqual(current, original);
  assert.equal(f.sqlite.prepare('SELECT superseded_by_login FROM auth_sessions WHERE token_hash=?').get(original).superseded_by_login, 1);
  assert.throws(() => f.sqlite.prepare('UPDATE auth_sessions SET revoked_at_ms=NULL,superseded_by_login=0 WHERE token_hash=?').run(original),
    /auth-session-replacement-fence/);
  const retry = await beginGuest(f, intent);
  const result = await f.oauth.complete(f.db, f.callback(retry, 'guest-fresh-proof'));
  assert.equal(result.status, 303);
  const live = f.sqlite.prepare('SELECT token_hash,guest_transfer_hash FROM auth_sessions WHERE revoked_at_ms IS NULL').all();
  assert.equal(live.length, 1);
  assert.notEqual(live[0].token_hash, original);
  assert.notEqual(live[0].token_hash, current);
  assert.ok(live[0].guest_transfer_hash);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 1);
});
