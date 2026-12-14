import { strict as assert } from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import { deriveKindeOwnerId } from '../../cloudflare/auth/kinde-owner-id.mjs';
import { createKindeErasureTargetCodec } from '../../cloudflare/jobs/kinde-erasure-target.mjs';
import { createKindeErasureTargetWriter } from '../../cloudflare/jobs/kinde-erasure-target-store.mjs';
import { applyCurrentD1RecoverySchema, applyCurrentD1Schema } from './current-d1-schema.mjs';

export const issuer = 'https://synthetic-tenant.kinde.com';
export const subject = 'kp_synthetic-deletion-reference';
export const keyId = 'synthetic-erasure-v1';
export const error = { message: 'kinde-erasure-target-unavailable' };
export const keyFor = (extractable = false) => crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, extractable, ['encrypt', 'decrypt']);

export function d1For(sqlite, { beforeWrite = () => {}, afterWrite = () => {}, afterFirst = () => {}, readFirst = (_sql, row) => row } = {}) {
  return {
    withSession(policy) {
      assert.equal(policy, 'first-primary');
      return { prepare(sql) {
        const statement = sqlite.prepare(sql);
        const bind = (...args) => ({
          async first() {
            const row = statement.get(...args) ?? null;
            afterFirst(sql, args);
            return readFirst(sql, row);
          },
          async all() { return { success: true, results: statement.all(...args) }; },
          async run() {
            beforeWrite(sql, args);
            const { changes } = statement.run(...args);
            afterWrite(sql, args);
            return { success: true, meta: { changes } };
          },
          bind,
        });
        return bind();
      } };
    },
  };
}

export async function erasureStoreFixture(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('PRAGMA foreign_keys = ON');
  applyCurrentD1Schema(sqlite);
  const uid = await deriveKindeOwnerId(issuer, subject);
  sqlite.prepare("INSERT INTO auth_principals VALUES (?, 'active', ?, 1)").run(uid, Date.now() - 1000);
  const codec = createKindeErasureTargetCodec({ issuer, keyId, key: await keyFor() });
  return { sqlite, codec, write: createKindeErasureTargetWriter(codec), identity: { uid, subject, authEpoch: 1 } };
}

export async function deletionAttemptFixture(t) {
  const { sqlite, identity, write, codec } = await erasureStoreFixture(t);
  const issuedAt = Date.now() - 1000;
  const sessionHash = 'b'.repeat(64);
  const alternateSession = 'a'.repeat(64);
  const createSession = sqlite.prepare('INSERT INTO auth_sessions (token_hash,uid,auth_epoch,csrf_hash,issued_at_ms,idle_expires_at_ms,absolute_expires_at_ms,revoked_at_ms) VALUES (?, ?, 1, ?, ?, ?, ?, NULL)');
  // Retain the old credential for negative proof and bounded erasure tests.
  // The attempt must be bound to the last-issued, still-authorized session.
  for (const hash of [alternateSession, sessionHash]) {
    createSession.run(hash, identity.uid, 'c'.repeat(64), issuedAt, issuedAt + 30_000, issuedAt + 60_000);
  }
  const attempt = {
    uid: identity.uid, authEpoch: 1, sessionHash, stateHash: 'd'.repeat(64), browserHash: 'e'.repeat(64),
    verifier: Buffer.alloc(32, 10).toString('base64url'), nonce: Buffer.alloc(32, 11).toString('base64url'),
  };
  return { sqlite, db: d1For(sqlite), attempt, alternateSession, identity, write, codec };
}

export function deletionRequestProof(attempt) {
  const { uid, authEpoch, sessionHash } = attempt;
  return {
    uid, authEpoch, sessionHash, receiptHash: '9'.repeat(64),
    authenticatedAtMs: Math.floor(Date.now() / 1000) * 1000 - 1000,
  };
}

export function openRecoveryFixture(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('PRAGMA foreign_keys = ON');
  applyCurrentD1RecoverySchema(sqlite);
  sqlite.exec("UPDATE recovery_control SET mode='open', generation=2");
  return { sqlite, db: d1For(sqlite) };
}

export function controlSchedulerClock(t, sqlite) {
  const clock = new DatabaseSync(':memory:');
  t.after(() => clock.close());
  let now = Date.now();
  const format = clock.prepare('SELECT strftime(?, ?) AS value');
  sqlite.function('strftime', (pattern, date) =>
    format.get(pattern, date === 'now' ? new Date(now).toISOString() : date).value);
  return ms => { now += ms; };
}
