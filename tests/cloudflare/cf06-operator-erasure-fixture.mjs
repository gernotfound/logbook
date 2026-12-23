import { strict as assert } from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { deriveKindeOwnerId } from '../../cloudflare/auth/kinde-owner-id.mjs';
import { wrapCloudAccountDataKey } from '../../cloudflare/api/cloud-key-crypto.mjs';
import erasureWorker from '../../cloudflare/jobs/health-erasure-worker.mjs';
import { createKindeErasureKeyring } from '../../cloudflare/jobs/kinde-erasure-keyring.mjs';
import { createKindeErasureTargetWriter } from '../../cloudflare/jobs/kinde-erasure-target-store.mjs';
import { runOperatorErasure } from '../../cloudflare/jobs/kinde-operator-erasure.mjs';
import { applyCurrentD1RecoverySchema, applyCurrentD1Schema } from './current-d1-schema.mjs';
import { d1For } from './cf06-kinde-erasure-fixture.mjs';

const ISSUER = 'https://synthetic-tenant.kinde.com';
const CLIENT_ID = 'synthetic-management-client';
const CLIENT_SECRET = 'synthetic-management-secret-value';
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
const jwks = { keys: [{ ...await exportJWK(publicKey), kid: 'synthetic', alg: 'RS256', use: 'sig' }] };

/** SQLite reads the same controlled clock as Date, so days can elapse. */
export function followDate(t, sqlite) {
  const clock = new DatabaseSync(':memory:');
  t.after(() => clock.close());
  const format = clock.prepare('SELECT strftime(?, ?) AS value');
  sqlite.function('strftime', (pattern, date) =>
    format.get(pattern, date === 'now' ? new Date(Date.now()).toISOString() : date).value);
  const julian = clock.prepare('SELECT julianday(?) AS value');
  sqlite.function('julianday', date =>
    julian.get(date === 'now' ? new Date(Date.now()).toISOString() : date).value);
}

/** Simulated Kinde Management API behind the real HTTP and JWT code paths. */
function simulatedKinde() {
  const state = {
    users: new Map(), deletes: [], lookups: 0, outage: false,
    /** @type {null | 'reply-lost' | 'refused'} */ deleteFault: null,
  };
  async function respond(input) {
    const request = input instanceof Request ? input : new Request(input);
    const url = new URL(request.url);
    assert.equal(url.origin, ISSUER);
    if (url.pathname === '/.well-known/jwks') return Response.json(jwks);
    if (state.outage) return new Response('synthetic outage with private detail', { status: 503 });
    const nowSeconds = Math.floor(Date.now() / 1000);
    if (url.pathname === '/oauth2/token') {
      const access_token = await new SignJWT({ azp: CLIENT_ID, gty: ['client_credentials'],
        scope: 'read:users delete:users' }).setProtectedHeader({ alg: 'RS256', kid: 'synthetic' })
        .setIssuer(ISSUER).setAudience(ISSUER + '/api').setIssuedAt(nowSeconds)
        .setExpirationTime(nowSeconds + 3600).sign(privateKey);
      return Response.json({ access_token, token_type: 'Bearer', expires_in: 3600 });
    }
    if (request.method === 'GET' && url.pathname === '/api/v1/users') {
      state.lookups += 1;
      const user = state.users.get(url.searchParams.get('user_id'));
      // The live tenant reports no match as null, not as an empty array.
      return Response.json({ code: 'OK', message: 'Success', users: user ? [user] : null, next_token: null });
    }
    if (request.method === 'DELETE' && url.pathname === '/api/v1/user') {
      const id = url.searchParams.get('id');
      state.deletes.push(id);
      if (state.deleteFault === 'refused') return new Response('refused', { status: 403 });
      state.users.delete(id);
      if (state.deleteFault === 'reply-lost') throw new TypeError('synthetic reply lost');
      return Response.json({ code: 'OK', message: 'User successfully deleted' });
    }
    throw new Error('unexpected provider request');
  }
  return { state, respond };
}

export async function operatorWorld(t) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 28, 9) });
  const kinde = simulatedKinde();
  t.mock.method(globalThis, 'fetch', kinde.respond);
  const open = apply => {
    const sqlite = new DatabaseSync(':memory:');
    t.after(() => sqlite.close());
    sqlite.exec('PRAGMA foreign_keys = ON');
    apply(sqlite);
    followDate(t, sqlite);
    return sqlite;
  };
  const app = open(applyCurrentD1Schema);
  const recovery = open(applyCurrentD1RecoverySchema);
  recovery.exec("UPDATE recovery_control SET mode='open', generation=2");
  const env = {
    DB: d1For(app), RECOVERY_DB: d1For(recovery), CF06_RECOVERY_GENERATION: '2',
    CF06_ERASURE_RUN_ENABLED: 'enabled', CF06_ERASURE_RUN_MODE: 'production-lifecycle',
    CF06_PROVIDER_ERASURE_ENABLED: 'enabled', CF06_OPERATOR_ERASURE_ENABLED: 'enabled',
    KINDE_ISSUER: ISSUER, KINDE_MANAGEMENT_CLIENT_ID: CLIENT_ID, KINDE_MANAGEMENT_CLIENT_SECRET: CLIENT_SECRET,
    KINDE_ERASURE_KEY_ID: 'synthetic-v1', KINDE_ERASURE_KEY_B64: Buffer.alloc(32, 7).toString('base64'),
  };
  const enroll = createKindeErasureTargetWriter(await createKindeErasureKeyring(ISSUER, env, true));
  const count = (table, uid) => app.prepare('SELECT COUNT(*) AS n FROM ' + table + ' WHERE uid=?').get(uid).n;
  const world = {
    app, recovery, env, kinde: kinde.state, count,
    advance(ms) { t.mock.timers.setTime(Date.now() + ms); },
    principal: uid => ({ ...app.prepare('SELECT status, auth_epoch FROM auth_principals WHERE uid=?').get(uid) }),
    order: uid => app.prepare('SELECT * FROM kinde_operator_erasure_orders WHERE uid=? ORDER BY ordered_at_ms DESC').get(uid),

    /** @param {string} name @param {{health?: boolean}} [options] */
    async createAccount(name, { health = true } = {}) {
      const subject = 'kp_synthetic_' + name;
      const uid = await deriveKindeOwnerId(ISSUER, subject);
      app.prepare("INSERT INTO auth_principals VALUES (?, 'active', ?, 1)").run(uid, Date.now() - 1000);
      await enroll(env.DB, { uid, subject, authEpoch: 1 });
      kinde.state.users.set(subject, { id: subject, email: name + '.private@example.test',
        created_on: '2026-12-01T10:00:00.000Z' });
      if (health) {
        app.prepare("INSERT INTO sync_subjects(uid,status,consent_revision,fence_epoch) VALUES (?,'active',1,1)").run(uid);
        app.prepare('INSERT INTO sync_state(uid,revision) VALUES (?,0)').run(uid);
        app.prepare(`INSERT INTO health_consent_acceptances
          (uid,consent_revision,privacy_version,terms_version,accepted_at_ms,over_18_confirmed)
          VALUES (?,1,'privacy-v1','terms-v1',?,1)`).run(uid, Date.now() - 1000);
        const key = await wrapCloudAccountDataKey(uid, new Uint8Array(32).fill(9), Buffer.alloc(32, 71).toString('base64'));
        app.prepare(`INSERT INTO cloud_account_keys
          (uid,consent_revision,format,version,key_version,iv,ciphertext,tag,issued_at_ms)
          VALUES (?,1,?,?,?,?,?,?,?)`).run(uid, key.format, key.version, key.keyVersion, key.iv, key.ciphertext, key.tag,
          Date.now() - 500);
        for (const path of ['', 'history_months/2026-11', 'history_months/2026-12']) {
          app.prepare('INSERT INTO sync_documents(uid,path,envelope_json,revision) VALUES (?,?,?,1)')
            .run(uid, path, '{"_sealed":"ciphertext-only"}');
        }
        recovery.prepare("INSERT INTO recovery_owner_fences VALUES (?, 'pending', 0, 1, 0, 1)").run(uid);
        recovery.prepare("UPDATE recovery_owner_fences SET status='active', consent_revision=1, change_seq=2 WHERE uid=?")
          .run(uid);
      }
      return { uid, subject };
    },

    /** The deployed cron lanes; an engine failure is a failed invocation. */
    async engine(minutes = 2) {
      for (let elapsed = 0; elapsed < minutes; elapsed += 2) {
        for (const cron of ['*/2 * * * *', '1-59/2 * * * *']) {
          world.advance(MINUTE);
          try { await erasureWorker.scheduled({ cron }, env); } catch { /* retried by a later cron */ }
        }
      }
    },

    /**
     * A Workflow instance: retries, serializable results and waits during
     * which the scheduled engine keeps running.
     * @param {any} payload
     * @param {{instanceId?: string, onSleep?: (name: string, ms: number) => any}} [options]
     */
    async run(payload, { instanceId = crypto.randomUUID(), onSleep = async () => {} } = {}) {
      const names = new Set();
      const once = name => { assert.ok(!names.has(name), 'duplicate step ' + name); names.add(name); };
      const step = {
        async do(name, config, callback) {
          once(name);
          for (let attempt = 0; ; attempt += 1) {
            try { return structuredClone(await callback()); } catch (error) {
              if (attempt === config.retries.limit) throw error;
              world.advance(20_000 * 2 ** attempt);
            }
          }
        },
        async sleep(name, ms) {
          once(name);
          assert.ok(Number.isSafeInteger(ms) && ms >= 1000 && ms <= 8 * DAY, 'bounded sleep: ' + ms);
          const until = Date.now() + ms;
          if (await onSleep(name, ms) === 'crash') throw new Error('synthetic instance crash');
          for (let ticks = 0; ticks < 20 && Date.now() + 2 * MINUTE <= until; ticks += 1) await world.engine();
          if (Date.now() < until) world.advance(until - Date.now());
          await world.engine();
        },
      };
      const result = await runOperatorErasure({ payload, instanceId }, step, env);
      assert.ok(names.size <= 900, 'Workflow steps on the Free plan');
      return result;
    },

    /** What the operator does: look, copy the prepared request, choose a reason. */
    async request(user, motivo) {
      const { perEliminare } = await world.run({ azione: 'controlla', utente: user });
      assert.ok(perEliminare, 'account can be ordered');
      return motivo ? { ...perEliminare, motivo } : perEliminare;
    },

    assertErased({ uid, subject }) {
      assert.equal(kinde.state.users.has(subject), false);
      assert.equal(world.principal(uid).status, 'deleted');
      for (const table of ['auth_sessions', 'sync_documents', 'cloud_account_keys', 'kinde_erasure_targets']) {
        assert.equal(count(table, uid), 0, table);
      }
      assert.equal(count('kinde_account_erasure_completions', uid), 1);
      assert.equal(recovery.prepare('SELECT COUNT(*) AS n FROM recovery_account_erasure_denials WHERE uid=?').get(uid).n, 1);
    },
    assertUntouched({ uid, subject }, { health = true } = {}) {
      assert.equal(kinde.state.users.has(subject), true);
      assert.deepEqual(world.principal(uid), { status: 'active', auth_epoch: 1 });
      assert.equal(count('kinde_erasure_targets', uid), 1);
      assert.equal(count('kinde_account_erasure_intents', uid), 0);
      if (health) assert.deepEqual([count('sync_documents', uid), count('cloud_account_keys', uid)], [3, 1]);
      assert.equal(recovery.prepare('SELECT COUNT(*) AS n FROM recovery_account_erasure_denials WHERE uid=?').get(uid).n, 0);
    },
  };
  return world;
}
