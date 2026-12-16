import assert from 'node:assert/strict';
import { applyCurrentD1Schema } from './current-d1-schema.mjs';
import { test } from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { issueVerifiedSession, SessionIssuanceError } from '../../cloudflare/auth/session-issuer.mjs';
import gate, { hashSessionSecret } from '../../cloudflare/auth/session-gate.mjs';
import { D1_NOW_MS } from '../../cloudflare/sql/d1-time.mjs';

const ORIGIN = 'https://candidate.example.invalid';

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys=ON');
  applyCurrentD1Schema(sqlite);
  const db = {
    prepare(sql) {
      return {
        bind(...params) {
          return {
            async run() {
              const outcome = sqlite.prepare(sql).run(...params);
              return { success: true, meta: { changes: outcome.changes } };
            },
            async first() {
              return sqlite.prepare(sql).get(...params) ?? null;
            },
          };
        },
      };
    },
    withSession(mode) {
      assert.equal(mode, 'first-primary');
      return this;
    },
  };
  const now = Date.now();
  sqlite.prepare('INSERT INTO auth_principals(uid,status,verified_at_ms,auth_epoch) VALUES (?,?,?,?)')
    .run('verified-a', 'active', now - 10000, 1);
  return { db, sqlite };
}

function tokens(issued) {
  assert.equal(issued.setCookies.length, 2);
  const session = issued.setCookies[0].match(/^__Host-logbook_session=([A-Za-z0-9_-]{43});/);
  const csrf = issued.setCookies[1].match(/^__Host-logbook_csrf=([A-Za-z0-9_-]{43});/);
  assert.ok(session);
  assert.ok(csrf);
  return { session: session[1], csrf: csrf[1] };
}

void test('issuer creates 32-byte random session and host-only CSRF cookies after verified principal', async () => {
  const { db, sqlite } = fixture();
  try {
    const readClock = sqlite.prepare(`SELECT ${D1_NOW_MS} AS ms`);
    const before = readClock.get().ms;
    const first = await issueVerifiedSession(db, 'verified-a');
    const second = await issueVerifiedSession(db, 'verified-a');
    const after = readClock.get().ms;
    const a = tokens(first);
    const b = tokens(second);
    assert.notEqual(a.session, b.session);
    assert.notEqual(a.csrf, b.csrf);
    assert.match(first.setCookies[0], /; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=604800$/);
    assert.match(first.setCookies[1], /; Path=\/; Secure; SameSite=Lax; Max-Age=604800$/);
    assert.doesNotMatch(first.setCookies[1], /HttpOnly/);
    assert.ok(first.idleExpiresAtMs >= before + 604800000);
    assert.ok(first.idleExpiresAtMs <= after + 604800000);
    assert.ok(first.absoluteExpiresAtMs >= before + 2592000000);
    assert.ok(first.absoluteExpiresAtMs <= after + 2592000000);
    const rows = sqlite.prepare('SELECT * FROM auth_sessions WHERE uid = ?').all('verified-a');
    assert.equal(rows.length, 2);
    assert.ok(rows.every(row => row.token_hash !== a.session && row.csrf_hash !== a.csrf));
    const expectedSessionHash = await hashSessionSecret(a.session);
    assert.ok(rows.some(row => row.token_hash === expectedSessionHash));
    assert.equal(rows[0].auth_epoch, 1);
    const active = rows.filter(row => row.revoked_at_ms === null);
    assert.deepEqual(active.map(row => row.token_hash), [await hashSessionSecret(b.session)]);
    assert.equal(rows.find(row => row.token_hash === expectedSessionHash).superseded_by_login, 1);
  } finally { sqlite.close(); }
});

void test('a verified account can create a session before initial health consent, not sync', async () => {
  const { db, sqlite } = fixture();
  try {
    const issued = await issueVerifiedSession(db, 'verified-a');
    assert.equal(tokens(issued).session.length, 43);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM sync_subjects').get().count, 0);
  } finally { sqlite.close(); }
});

void test('unverified, disabled, deleted, future-verified and invalid principal cannot issue', async () => {
  const mutations = [
    "UPDATE auth_principals SET verified_at_ms=NULL, auth_epoch=auth_epoch+1 WHERE uid='verified-a'",
    "UPDATE auth_principals SET status='disabled' WHERE uid='verified-a'",
    "UPDATE auth_principals SET status='deleted' WHERE uid='verified-a'",
    "UPDATE auth_principals SET verified_at_ms=9999999999999 WHERE uid='verified-a'",
  ];
  for (const mutation of mutations) {
    const { db, sqlite } = fixture();
    try {
      sqlite.exec(mutation);
      await assert.rejects(issueVerifiedSession(db, 'verified-a'), SessionIssuanceError);
      assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM auth_sessions').get().count, 0);
    } finally { sqlite.close(); }
  }
  const { db, sqlite } = fixture();
  try {
    for (const uid of ['', '/not-owner', ' verified-a', 'other-owner']) {
      await assert.rejects(issueVerifiedSession(db, uid), SessionIssuanceError);
    }
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM auth_sessions').get().count, 0);
  } finally { sqlite.close(); }
});

void test('a provider error or missing issuance row never produces a cookie', async () => {
  const { sqlite } = fixture();
  try {
    const broken = {
      prepare: () => ({ bind: () => ({ first: async () => null }) }),
    };
    await assert.rejects(issueVerifiedSession(broken, 'verified-a'), SessionIssuanceError);
    const failed = {
      prepare: () => ({ bind: () => ({ first: async () => { throw Error('synthetic D1 outage'); } }) }),
    };
    await assert.rejects(issueVerifiedSession(failed, 'verified-a'), SessionIssuanceError);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM auth_sessions').get().count, 0);
  } finally { sqlite.close(); }
});

void test('newly issued cookie is valid only under current consent and epoch; CSRF is session-bound', async () => {
  const { db, sqlite } = fixture();
  try {
    const issued = await issueVerifiedSession(db, 'verified-a');
    const { session, csrf } = tokens(issued);
    const header = () => ({
      origin: ORIGIN,
      'x-original-route': '/v1/sync/commit',
      'x-original-method': 'POST',
      cookie: '__Host-logbook_session=' + session + '; __Host-logbook_csrf=' + csrf,
      'x-csrf-token': csrf,
    });
    const env = {
      DB: db, API_ORIGIN: ORIGIN, CONSENT_PRIVACY_VERSION: '1.3.11-draft.1', CONSENT_TERMS_VERSION: '1.2.7-draft.1',
      API_RATE_LIMITER: { limit: async () => ({ success: true }) },
    };
    const call = () => gate.fetch(new Request('https://auth-gate.internal/__internal/authorize', {
      method: 'POST', headers: header(),
    }), env);
    // The session itself does not authorize a first consent.
    assert.equal((await call()).status, 401);
    sqlite.prepare('INSERT INTO sync_subjects(uid,status,consent_revision,fence_epoch) VALUES (?,?,?,?)')
      .run('verified-a', 'active', 1, 1);
    sqlite.prepare('INSERT INTO sync_state(uid,revision) VALUES (?,?)').run('verified-a', 0);
    sqlite.prepare('INSERT INTO health_consent_acceptances(uid,consent_revision,privacy_version,terms_version,accepted_at_ms,over_18_confirmed) VALUES (?,1,?,?,?,1)')
      .run('verified-a', '1.3.11-draft.1', '1.2.7-draft.1', Date.now() - 1000);
    const active = await call();
    assert.equal(active.status, 200);
    assert.deepEqual((await active.json()).uid, 'verified-a');
    sqlite.exec("UPDATE auth_principals SET auth_epoch=2 WHERE uid='verified-a'");
    assert.equal((await call()).status, 401);
  } finally { sqlite.close(); }
});

void test('concurrent verified logins leave one authorized session, without changing owner epoch', async () => {
  const { db, sqlite } = fixture();
  try {
    sqlite.prepare('INSERT INTO auth_principals(uid,status,verified_at_ms,auth_epoch) VALUES (?,?,?,?)')
      .run('verified-b', 'active', Date.now() - 10000, 1);
    const other = await issueVerifiedSession(db, 'verified-b');
    const issued = await Promise.all(Array.from({ length: 5 }, () => issueVerifiedSession(db, 'verified-a')));
    const env = {
      DB: db, API_ORIGIN: ORIGIN,
      API_RATE_LIMITER: { limit: async () => ({ success: true }) },
    };
    const status = async session => {
      const t = tokens(session);
      return (await gate.fetch(new Request('https://auth-gate.internal/__internal/authorize', {
        method: 'POST', headers: {
          origin: ORIGIN, 'x-original-route': '/v1/consent/status', 'x-original-method': 'POST',
          cookie: '__Host-logbook_session=' + t.session,
          'x-csrf-token': t.csrf,
        },
      }), env)).status;
    };
    const outcomes = await Promise.all(issued.map(status));
    assert.deepEqual(outcomes.sort(), [200, 401, 401, 401, 401]);
    assert.equal(await status(other), 200);
    assert.deepEqual(sqlite.prepare('SELECT uid, COUNT(*) AS n FROM auth_sessions WHERE revoked_at_ms IS NULL GROUP BY uid ORDER BY uid').all()
      .map(row => [row.uid, row.n]), [['verified-a', 1], ['verified-b', 1]]);
    assert.equal(sqlite.prepare('SELECT auth_epoch FROM auth_principals WHERE uid=?').get('verified-a').auth_epoch, 1);
    const incumbent = sqlite.prepare('SELECT token_hash FROM auth_sessions WHERE uid=? AND revoked_at_ms IS NULL').get('verified-a').token_hash;
    const broken = { prepare: () => ({ bind: () => ({ first: async () => { throw Error('before insert'); } }) }) };
    await assert.rejects(issueVerifiedSession(broken, 'verified-a'), SessionIssuanceError);
    assert.equal(sqlite.prepare('SELECT token_hash FROM auth_sessions WHERE uid=? AND revoked_at_ms IS NULL').get('verified-a').token_hash, incumbent);
  } finally { sqlite.close(); }
});

void test('0027 keeps the newest valid session deterministically without deleting history', () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys=ON');
  try {
    const directory = new URL('../../cloudflare/api/migrations/', import.meta.url);
    const names = readdirSync(directory).filter(name => /^\d{4}_.+\.sql$/.test(name)).sort();
    const migration = '0027_single_account_session.sql';
    for (const name of names.filter(name => name < migration)) {
      sqlite.exec(readFileSync(new URL(name, directory), 'utf8'));
    }
    const now = Date.now();
    for (const uid of ['owner-a', 'owner-b']) {
      sqlite.prepare('INSERT INTO auth_principals(uid,status,verified_at_ms,auth_epoch) VALUES (?, ?, ?, 1)')
        .run(uid, 'active', now - 100000);
    }
    const insert = sqlite.prepare(`INSERT INTO auth_sessions
      (token_hash,uid,auth_epoch,csrf_hash,issued_at_ms,idle_expires_at_ms,absolute_expires_at_ms,revoked_at_ms)
      VALUES (?,?,1,?,?,?,?,?)`);
    const add = (letter, uid, issued, expiry, revoked = null) =>
      insert.run(letter.repeat(64), uid, letter.repeat(64), issued, expiry, expiry + 10000, revoked);
    add('a', 'owner-a', now - 5000, now + 600000);
    add('b', 'owner-a', now - 1000, now + 600000);
    add('c', 'owner-a', now - 1000, now + 600000);
    add('d', 'owner-a', now - 800, now - 500);
    add('e', 'owner-a', now - 700, now + 600000, now - 600);
    add('f', 'owner-b', now - 5000, now + 600000);
    sqlite.exec(readFileSync(new URL(migration, directory), 'utf8'));
    const rows = sqlite.prepare('SELECT * FROM auth_sessions ORDER BY token_hash').all();
    assert.equal(rows.length, 6);
    assert.deepEqual(rows.filter(row => row.revoked_at_ms === null).map(row => row.token_hash),
      ['c'.repeat(64), 'f'.repeat(64)]);
    assert.deepEqual(rows.map(row => row.superseded_by_login), [1, 1, 0, 0, 0, 0]);
    assert.equal(rows[4].revoked_at_ms, now - 600);
    assert.deepEqual(sqlite.prepare('SELECT auth_epoch FROM auth_principals ORDER BY uid').all().map(row => row.auth_epoch), [1, 1]);
  } finally { sqlite.close(); }
});

void test('lost issuance acknowledgement leaves old credentials revoked and permits a fresh verified login', async () => {
  const { db, sqlite } = fixture();
  try {
    const first = await issueVerifiedSession(db, 'verified-a');
    const oldHash = await hashSessionSecret(tokens(first).session);
    const lostAck = {
      prepare(sql) {
        return {
          bind(...params) {
            return {
              async first() {
                assert.ok(await db.prepare(sql).bind(...params).first());
                throw Error('synthetic acknowledgement lost after commit');
              },
            };
          },
        };
      },
    };
    await assert.rejects(issueVerifiedSession(lostAck, 'verified-a'), SessionIssuanceError);
    const rows = sqlite.prepare('SELECT token_hash, revoked_at_ms FROM auth_sessions WHERE uid = ?').all('verified-a');
    assert.equal(rows.length, 2);
    assert.ok(rows.find(row => row.token_hash === oldHash).revoked_at_ms !== null);
    assert.equal(rows.filter(row => row.revoked_at_ms === null).length, 1);
    const fresh = await issueVerifiedSession(db, 'verified-a');
    const active = sqlite.prepare('SELECT token_hash FROM auth_sessions WHERE uid = ? AND revoked_at_ms IS NULL').all('verified-a');
    assert.deepEqual(active.map(row => row.token_hash), [await hashSessionSecret(tokens(fresh).session)]);
  } finally { sqlite.close(); }
});
