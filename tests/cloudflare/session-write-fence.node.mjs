import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { activeSessionArgs } from '../../cloudflare/auth/session-write-fence.mjs';
import { sessionFencedHashArgs, sessionFencedRequestHashSql } from './retired-document-store.mjs';

const HASH = 'b'.repeat(64);
const REQUEST = 'd'.repeat(64);
const UID = 'fence-owner';
const HOUR = 3_600_000;

// Plain tables on purpose: the production constraints reject most of these
// states earlier, so only here can each condition of the last check be
// observed on its own.
function facts() {
  const now = Date.now();
  return {
    auth_sessions: { token_hash: HASH, uid: UID, auth_epoch: 5, revoked_at_ms: null,
      issued_at_ms: now - HOUR, idle_expires_at_ms: now + HOUR, absolute_expires_at_ms: now + HOUR },
    auth_principals: { uid: UID, status: 'active', auth_epoch: 5, verified_at_ms: now - HOUR },
    sync_subjects: { uid: UID, status: 'active', fence_epoch: 5, consent_revision: 3, erased_before_revision: 2 },
    health_consent_acceptances: { uid: UID, consent_revision: 3, over_18_confirmed: 1, accepted_at_ms: now - HOUR },
  };
}
function writtenHash(change = () => {}) {
  const db = new DatabaseSync(':memory:');
  try {
    const rows = facts();
    change(rows);
    for (const [table, row] of Object.entries(rows)) {
      const columns = Object.keys(row);
      db.exec(`CREATE TABLE ${table} (${columns.join(',')})`);
      db.prepare(`INSERT INTO ${table} VALUES (${columns.map(() => '?').join(',')})`).run(...Object.values(row));
    }
    return db.prepare(`SELECT ${sessionFencedRequestHashSql} AS hash`)
      .get(...sessionFencedHashArgs(HASH, UID, 5, REQUEST)).hash;
  } finally { db.close(); }
}

void test('a protected write keeps its hash only while session, account and consent are all current', () => {
  assert.equal(writtenHash(), REQUEST);
  const later = Date.now() + HOUR;
  const earlier = Date.now() - 1;
  for (const [table, column, value] of [
    ['auth_sessions', 'token_hash', 'e'.repeat(64)],
    ['auth_sessions', 'uid', 'another-owner'],
    ['auth_sessions', 'auth_epoch', 4],
    ['auth_sessions', 'revoked_at_ms', earlier],
    ['auth_sessions', 'issued_at_ms', later],
    ['auth_sessions', 'idle_expires_at_ms', earlier],
    ['auth_sessions', 'absolute_expires_at_ms', earlier],
    ['auth_principals', 'status', 'disabled'],
    ['auth_principals', 'auth_epoch', 6],
    ['auth_principals', 'verified_at_ms', null],
    ['auth_principals', 'verified_at_ms', later],
    ['sync_subjects', 'status', 'withdrawn'],
    ['sync_subjects', 'fence_epoch', 6],
    ['sync_subjects', 'consent_revision', 4],
    ['sync_subjects', 'erased_before_revision', 3],
    ['health_consent_acceptances', 'uid', 'another-owner'],
    ['health_consent_acceptances', 'consent_revision', 1],
    ['health_consent_acceptances', 'over_18_confirmed', 0],
    ['health_consent_acceptances', 'accepted_at_ms', 0],
    ['health_consent_acceptances', 'accepted_at_ms', later],
  ]) {
    assert.equal(writtenHash(rows => { rows[table][column] = value; }), '', `${table}.${column}=${value}`);
  }
  // An even generation is a withdrawal even when every other fact agrees.
  assert.equal(writtenHash(rows => {
    rows.sync_subjects.consent_revision = 4;
    rows.sync_subjects.erased_before_revision = 3;
    rows.health_consent_acceptances.consent_revision = 4;
  }), '');
});

void test('the check refuses malformed identities before reaching SQL', () => {
  assert.deepEqual(activeSessionArgs(HASH, UID, 1), [HASH, UID, 1]);
  for (const args of [
    [undefined, UID, 5], ['B'.repeat(64), UID, 5], [HASH + 'b', UID, 5],
    [HASH, null, 5], [HASH, '', 5], [HASH, 'u'.repeat(129), 5], [HASH, ' ' + UID, 5], [HASH, 'a/b', 5],
    [HASH, UID, 0], [HASH, UID, 1.5], [HASH, UID, '5'],
  ]) assert.throws(() => activeSessionArgs(...args), { name: 'TypeError', message: 'invalid-session-fence' });
  assert.equal(activeSessionArgs(HASH, 'u'.repeat(128), 5)[1].length, 128);
  for (const hash of [undefined, '', 'D'.repeat(64), 'd'.repeat(63), 'd'.repeat(65)]) {
    assert.throws(() => sessionFencedHashArgs(HASH, UID, 5, hash), { name: 'TypeError', message: 'invalid-request-hash' });
  }
});
