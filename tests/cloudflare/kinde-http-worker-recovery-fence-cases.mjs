import assert from 'node:assert/strict';
import test from 'node:test';
import { deriveKindeOwnerId } from '../../cloudflare/auth/kinde-owner-id.mjs';
import { fixture, ORIGIN, ISSUER, SESSION, START, CALLBACK, cloudCall } from './kinde-http-worker-fixture.mjs';

export function registerRecoveryFenceTests() {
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
}
