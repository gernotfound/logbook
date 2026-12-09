import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { consumeKindeDeletionAttempt, saveKindeDeletionAttempt } from '../../cloudflare/auth/kinde-deletion-attempts.mjs';
import { deriveKindeOwnerId } from '../../cloudflare/auth/kinde-owner-id.mjs';
import healthErasureWorker from '../../cloudflare/jobs/health-erasure-worker.mjs';
import { acceptKindeAccountErasure, recordKindeAccountErasureIntent, requestKindeAccountErasure } from '../../cloudflare/jobs/kinde-account-erasure-requests.mjs';
import { createKindeErasureTargetCodec } from '../../cloudflare/jobs/kinde-erasure-target.mjs';
import { requireIndependentAccountAccess } from '../../cloudflare/recovery/account-erasure-denials.mjs';
import { requireIndependentOwnerFence } from '../../cloudflare/recovery/independent-owner-fence.mjs';
import { applyCurrentD1RecoverySchema } from './current-d1-schema.mjs';
import { issuer, subject, keyId, error, keyFor, d1For, erasureStoreFixture, deletionAttemptFixture, deletionRequestProof, openRecoveryFixture } from './cf06-kinde-erasure-fixture.mjs';

void test('every scheduled lane rejects missing or noncanonical recovery pins without touching D1', async () => {
  const never = { withSession() { throw new Error('unexpected-d1-access'); } };
  for (const mode of [undefined, 'health', 'account-application', 'alternating-application',
    'inactivity-dry-run', 'inactivity-enqueue']) {
    for (const pin of [undefined, null, 2, '0', '02', '2.0', '1e3', '9007199254740992']) {
      const env = { DB: never, RECOVERY_DB: never, CF06_ERASURE_RUN_ENABLED: 'enabled',
        CF06_ERASURE_RUN_MODE: mode, CF06_INACTIVITY_ENQUEUE_ENABLED: 'enabled',
        CF06_RECOVERY_GENERATION: pin };
      assert.deepEqual(await healthErasureWorker.scheduled(null, env), { outcome: 'paused' },
        `${mode ?? 'default'}: ${String(pin)}`);
    }
  }
});

void test('derives the same public owner identifier as the trusted callback contract', async () => {
  const expected = 'k_' + createHash('sha256')
    .update('thelogbook:kinde-owner:v1\0' + issuer + '\0' + subject)
    .digest('base64url');
  assert.equal(await deriveKindeOwnerId(issuer, subject), expected);
  assert.notEqual(await deriveKindeOwnerId('https://other-tenant.kinde.com', subject), expected);
  for (const invalid of ['https://synthetic-tenant.kinde.com/extra', 'https://name@synthetic-tenant.kinde.com', 'http://synthetic-tenant.kinde.com']) {
    await assert.rejects(deriveKindeOwnerId(invalid, subject), /invalid-kinde-owner-input/);
  }
});

void test('seals only the subject bound to its owner and keeps the provider identifier outside stored metadata', async () => {
  const key = await keyFor();
  const uid = await deriveKindeOwnerId(issuer, subject);
  const codec = createKindeErasureTargetCodec({ issuer, keyId, key });
  const first = await codec.seal({ uid, subject });
  const second = await codec.seal({ uid, subject });
  assert.equal(await codec.open(uid, structuredClone(first)), subject);
  assert.notEqual(first.iv, second.iv);
  assert.equal(JSON.stringify(first).includes(subject), false);
  await assert.rejects(codec.seal({ uid, subject: 'kp_different-synthetic-user' }), error);
});

void test('fails closed on owner, tenant, key or ciphertext changes', async () => {
  const key = await keyFor();
  const uid = await deriveKindeOwnerId(issuer, subject);
  const otherUid = await deriveKindeOwnerId(issuer, 'kp_other-synthetic-user');
  const codec = createKindeErasureTargetCodec({ issuer, keyId, key });
  const record = await codec.seal({ uid, subject });
  const wrongKey = createKindeErasureTargetCodec({ issuer, keyId, key: await keyFor() });
  const wrongIssuer = createKindeErasureTargetCodec({ issuer: 'https://other-tenant.kinde.com', keyId, key });
  const wrongVersion = createKindeErasureTargetCodec({ issuer, keyId: 'next', key });
  await assert.rejects(codec.open(otherUid, { ...record, uid: otherUid }), error);
  await assert.rejects(wrongKey.open(uid, record), error);
  await assert.rejects(wrongIssuer.open(uid, record), error);
  await assert.rejects(wrongVersion.open(uid, { ...record, keyId: 'next' }), error);
  for (const invalid of [{ ...record, version: 2 }, { ...record, subject }, { ...record, iv: record.iv + '=' },
    { ...record, ciphertext: (record.ciphertext[0] === 'A' ? 'B' : 'A') + record.ciphertext.slice(1) }]) {
    await assert.rejects(codec.open(uid, invalid), error);
  }
});

void test('rejects a key that can be exported or a missing key identifier', async () => {
  const key = await keyFor(true);
  const privateKey = await keyFor();
  assert.throws(() => createKindeErasureTargetCodec({ issuer, keyId, key }), error);
  assert.throws(() => createKindeErasureTargetCodec({ issuer, keyId: '', key: privateKey }), error);
});

void test('stores one recoverable encrypted target for repeated and concurrent verified callbacks', async (t) => {
  const { sqlite, write, identity } = await erasureStoreFixture(t);
  const db = d1For(sqlite);
  await Promise.all([write(db, identity), write(db, identity)]);
  const targetRows = sqlite.prepare('SELECT * FROM kinde_erasure_targets');
  const before = targetRows.all();
  assert.equal(before.length, 1);
  assert.equal(before[0].uid, identity.uid);
  assert.equal(JSON.stringify(before).includes(identity.subject), false);
  await write(db, identity);
  await assert.rejects(write(db, { ...identity, subject: 'kp_foreign' }), /kinde-erasure-target-storage-unavailable/);
  assert.deepEqual(targetRows.all(), before);
  assert.throws(() => sqlite.exec('INSERT OR REPLACE INTO kinde_erasure_targets SELECT * FROM kinde_erasure_targets'),
    /kinde-erasure-target-fenced/);
  assert.throws(() => sqlite.exec('UPDATE kinde_erasure_targets SET iv=iv'), /kinde-erasure-target-immutable/);
  assert.throws(() => sqlite.exec('DELETE FROM kinde_erasure_targets'), /kinde-erasure-target-retained/);
});

void test('the candidate schema adds empty erasure tables to populated 0011 without altering identities', async (t) => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('PRAGMA foreign_keys = ON');
  const migrations = new URL('../../cloudflare/api/migrations/', import.meta.url);
  const beforeTargets = readdirSync(migrations).filter(name => /^00(0[1-9]|1[01])_.*\.sql$/.test(name)).sort();
  assert.equal(beforeTargets.length, 11);
  for (const name of beforeTargets) sqlite.exec(readFileSync(new URL(name, migrations), 'utf8'));
  const uid = await deriveKindeOwnerId(issuer, subject);
  const issued = Date.now() - 1000;
  sqlite.prepare("INSERT INTO auth_principals VALUES (?, 'active', ?, 1)").run(uid, issued);
  sqlite.prepare('INSERT INTO auth_sessions (token_hash,uid,auth_epoch,csrf_hash,issued_at_ms,idle_expires_at_ms,absolute_expires_at_ms,revoked_at_ms) VALUES (?, ?, 1, ?, ?, ?, ?, NULL)')
    .run('a'.repeat(64), uid, 'b'.repeat(64), issued, issued + 30_000, issued + 60_000);
  const principals = sqlite.prepare('SELECT * FROM auth_principals');
  const sessions = sqlite.prepare('SELECT * FROM auth_sessions');
  const oldPrincipals = principals.all();
  const oldSessions = sessions.all();

  sqlite.exec(readFileSync(new URL('0012_kinde_erasure_decisions.sql', migrations), 'utf8'));

  assert.deepEqual(principals.all(), oldPrincipals);
  assert.deepEqual(sessions.all(), oldSessions);
  assert.deepEqual(sqlite.prepare('SELECT * FROM kinde_erasure_targets').all(), []);
  assert.deepEqual(sqlite.prepare('SELECT * FROM kinde_deletion_oauth_attempts').all(), []);
  assert.deepEqual(sqlite.prepare('SELECT * FROM kinde_account_erasure_intents').all(), []);
  assert.deepEqual(sqlite.prepare('SELECT * FROM kinde_account_erasure_requests').all(), []);
  assert.deepEqual(sqlite.prepare('SELECT * FROM kinde_account_erasure_provider_progress').all(), []);
  assert.deepEqual(sqlite.prepare('SELECT * FROM kinde_account_erasure_completions').all(), []);
  assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});

void test('requires a new primary read to recover a lost insertion response and fences an epoch change', async (t) => {
  const { sqlite, write, identity } = await erasureStoreFixture(t);
  const count = sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_erasure_targets');
  let writes = 0;
  await assert.rejects(write(d1For(sqlite, { beforeWrite() {
    sqlite.exec("UPDATE auth_principals SET status='disabled', auth_epoch=2");
  } }), identity), /kinde-erasure-target-storage-unavailable/);
  assert.equal(count.get().n, 0);

  sqlite.exec("UPDATE auth_principals SET status='active', auth_epoch=3");
  const current = { ...identity, authEpoch: 3 };
  await write(d1For(sqlite, { afterWrite() {
    writes += 1;
    throw new Error('committed but synthetic D1 reply lost');
  } }), current);
  assert.equal(writes, 1);
  assert.equal(count.get().n, 1);
  await assert.rejects(write(d1For(sqlite), identity), /kinde-erasure-target-storage-unavailable/);
});

void test('uses one deletion proof across concurrent callbacks and binds it to the original browser and session', async (t) => {
  const { db, sqlite, attempt, alternateSession } = await deletionAttemptFixture(t);
  assert.equal(await saveKindeDeletionAttempt(db, attempt), true);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 0);
  assert.equal(await consumeKindeDeletionAttempt(db, { ...attempt, browserHash: 'f'.repeat(64) }), null);
  assert.equal(await consumeKindeDeletionAttempt(db, { ...attempt, sessionHash: alternateSession }), null);
  const results = await Promise.all([
    consumeKindeDeletionAttempt(db, attempt), consumeKindeDeletionAttempt(db, attempt),
  ]);
  const saved = results.find(Boolean);
  assert.equal(results.filter(Boolean).length, 1);
  assert.deepEqual(saved, {
    expectedUid: attempt.uid, authEpoch: 1, startedAtMs: saved.startedAtMs,
    verifier: attempt.verifier, nonce: attempt.nonce,
  });
  assert.ok(Number.isSafeInteger(saved.startedAtMs) && saved.startedAtMs > 0);
  assert.equal(await consumeKindeDeletionAttempt(db, attempt), null);
});

void test('rejects expired and revoked deletion proof and keeps ordinary login isolated', async (t) => {
  const { db, sqlite, attempt } = await deletionAttemptFixture(t);
  assert.equal(await saveKindeDeletionAttempt(db, { ...attempt, authEpoch: 2 }), false);
  assert.equal(await saveKindeDeletionAttempt(db, { ...attempt, uid: 'k_' + 'a'.repeat(43) }), false);
  assert.equal(await saveKindeDeletionAttempt(db, attempt), true);
  sqlite.exec('UPDATE kinde_deletion_oauth_attempts SET issued_at_ms = 1, expires_at_ms = 300001');
  assert.equal(await consumeKindeDeletionAttempt(db, attempt), null);
  assert.equal(await saveKindeDeletionAttempt(db, attempt), true, 'expired state is pruned');
  sqlite.prepare('UPDATE auth_sessions SET revoked_at_ms = ? WHERE token_hash = ?')
    .run(Date.now(), attempt.sessionHash);
  assert.equal(await consumeKindeDeletionAttempt(db, attempt), null);
  assert.equal(await saveKindeDeletionAttempt(db, attempt), false);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 0);
});

void test('one reauthenticated request fences the owner and queues active health erasure even after lost acknowledgement', async (t) => {
  const { db, sqlite, attempt, identity, write } = await deletionAttemptFixture(t);
  const proof = deletionRequestProof(attempt);
  const denied = async (intent) => intent.uid === proof.uid && intent.authEpoch === proof.authEpoch;
  await write(db, identity);
  const foreignUid = await deriveKindeOwnerId(issuer, 'kp_other-owner');
  sqlite.prepare("INSERT INTO auth_principals VALUES (?, 'active', ?, 1)").run(foreignUid, Date.now() - 1000);
  sqlite.prepare("INSERT INTO sync_subjects(uid,status,consent_revision,fence_epoch) VALUES (?,'active',1,1)").run(attempt.uid);
  assert.equal(await recordKindeAccountErasureIntent(db, { ...proof, authenticatedAtMs: proof.authenticatedAtMs - 300_000 }), null);
  assert.equal(await recordKindeAccountErasureIntent(db, { ...proof, sessionHash: '2'.repeat(64) }), null);
  const lostAck = d1For(sqlite, { afterWrite() { throw new Error('synthetic request ACK lost'); } });
  const intent = await recordKindeAccountErasureIntent(lostAck, proof);
  assert.equal(intent.uid, proof.uid);
  assert.equal(await requestKindeAccountErasure(db, intent, async () => false), false);
  assert.equal(await requestKindeAccountErasure(db, { ...intent, receiptHash: '8'.repeat(64) }, denied), false);
  assert.equal(sqlite.prepare('SELECT status FROM sync_subjects WHERE uid=?').get(attempt.uid).status, 'active');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM health_erasure_jobs').get().n, 0);
  // All sessions were invalidated after the durable decision. Acceptance
  // must resume from that decision while fencing the new auth epoch.
  sqlite.prepare('UPDATE auth_principals SET auth_epoch = 2 WHERE uid=?').run(attempt.uid);
  sqlite.exec(`CREATE TRIGGER synthetic_late_failure BEFORE UPDATE ON auth_principals
    WHEN NEW.status = 'disabled' BEGIN SELECT RAISE(ABORT, 'synthetic late failure'); END`);
  await assert.rejects(requestKindeAccountErasure(db, intent, denied), /kinde-erasure-request-unavailable/);
  assert.equal(sqlite.prepare('SELECT status FROM sync_subjects WHERE uid=?').get(attempt.uid).status, 'active');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM health_erasure_jobs').get().n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_requests').get().n, 0);
  sqlite.exec('DROP TRIGGER synthetic_late_failure');

  assert.equal(await requestKindeAccountErasure(lostAck, intent, denied), true);
  assert.equal(await requestKindeAccountErasure(db, intent, denied), true);
  const principals = sqlite.prepare('SELECT status, auth_epoch FROM auth_principals WHERE uid=?');
  assert.deepEqual({ ...principals.get(attempt.uid) }, { status: 'disabled', auth_epoch: 3 });
  assert.deepEqual({ ...principals.get(foreignUid) }, { status: 'active', auth_epoch: 1 });
  assert.equal(sqlite.prepare('SELECT status FROM sync_subjects WHERE uid=?').get(attempt.uid).status, 'withdrawn');
  assert.equal(sqlite.prepare('SELECT status FROM health_erasure_jobs WHERE uid=?').get(attempt.uid).status, 'pending');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM health_erasure_jobs').get().n, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_requests').get().n, 1);
  assert.throws(() => sqlite.prepare("UPDATE auth_principals SET status='active', auth_epoch=4 WHERE uid=?").run(attempt.uid),
    /kinde-account-erasure-request-retained/);
});

void test('an atomic erasure request rolls back on failure and identity-only owners get no synthetic health job', async (t) => {
  const { db, sqlite, attempt, identity, write } = await deletionAttemptFixture(t);
  const proof = deletionRequestProof(attempt);
  const denied = async () => true;
  assert.equal(await recordKindeAccountErasureIntent(db, proof), null, 'an unrecorded Kinde target cannot queue');
  await write(db, identity);
  const intent = await recordKindeAccountErasureIntent(db, proof);
  sqlite.exec(`CREATE TRIGGER synthetic_failure BEFORE UPDATE ON auth_principals
    WHEN NEW.status = 'disabled' BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END`);
  await assert.rejects(requestKindeAccountErasure(db, intent, denied), /kinde-erasure-request-unavailable/);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_requests').get().n, 0);
  assert.equal(sqlite.prepare('SELECT status FROM auth_principals WHERE uid = ?').get(attempt.uid).status, 'active');
  sqlite.exec('DROP TRIGGER synthetic_failure');
  assert.equal(await requestKindeAccountErasure(db, intent, denied), true);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM health_erasure_jobs').get().n, 0);
  assert.equal(sqlite.prepare('SELECT status FROM auth_principals WHERE uid = ?').get(attempt.uid).status, 'disabled');
});

void test('the independent denial survives application failure while the primary still shows active access', async (t) => {
  const { db, sqlite, attempt, identity, write } = await deletionAttemptFixture(t);
  const registry = new DatabaseSync(':memory:');
  t.after(() => registry.close());
  registry.exec('PRAGMA foreign_keys = ON');
  applyCurrentD1RecoverySchema(registry);
  const registryDb = d1For(registry);
  const otherUid = await deriveKindeOwnerId(issuer, 'kp_independent-other');
  const proof = deletionRequestProof(attempt);
  await write(db, identity);
  const intent = await recordKindeAccountErasureIntent(db, proof);
  assert.throws(() => acceptKindeAccountErasure(db, db, intent), /kinde-erasure-request-unavailable/);
  await assert.rejects(acceptKindeAccountErasure(db, registryDb, intent), /kinde-erasure-request-unavailable/);
  assert.equal(registry.prepare('SELECT COUNT(*) AS n FROM recovery_account_erasure_denials').get().n, 0);
  await assert.rejects(requireIndependentAccountAccess(registryDb, identity.uid), /independent-recovery-fence-unavailable/);

  registry.exec("UPDATE recovery_control SET mode='open', generation=2");
  const enroll = registry.prepare("INSERT INTO recovery_owner_fences VALUES (?, 'pending', 0, 1, 0, 1)");
  const activate = registry.prepare("UPDATE recovery_owner_fences SET status='active', consent_revision=1, change_seq=2 WHERE uid=?");
  for (const uid of [identity.uid, otherUid]) { enroll.run(uid); activate.run(uid); }
  const originalScope = { uid: identity.uid, status: 'active', consentRevision: 1, fenceEpoch: 1, erasedBeforeRevision: 0 };
  await requireIndependentAccountAccess(registryDb, identity.uid);
  assert.equal(await requireIndependentOwnerFence(registryDb, originalScope), 2);
  sqlite.prepare("INSERT INTO sync_subjects(uid,status,consent_revision,fence_epoch) VALUES (?,'active',1,1)").run(identity.uid);
  sqlite.exec(`CREATE TRIGGER pause_application_acceptance BEFORE UPDATE ON auth_principals
    WHEN NEW.status = 'disabled' BEGIN SELECT RAISE(ABORT, 'synthetic application outage'); END`);
  const unknownRegistryAck = d1For(registry, { afterWrite() { throw new Error('synthetic registry ACK lost'); } });
  await assert.rejects(acceptKindeAccountErasure(db, unknownRegistryAck, intent), /kinde-erasure-request-unavailable/);
  const denied = registry.prepare('SELECT * FROM recovery_account_erasure_denials').get();
  assert.equal(denied.uid, identity.uid);
  assert.notEqual(denied.intent_digest, intent.receiptHash);
  assert.equal(sqlite.prepare('SELECT status FROM auth_principals WHERE uid=?').get(identity.uid).status, 'active');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_requests').get().n, 0);
  await assert.rejects(requireIndependentAccountAccess(registryDb, identity.uid), /independent-recovery-fence-unavailable/);
  await assert.rejects(requireIndependentOwnerFence(registryDb, originalScope), /independent-recovery-fence-unavailable/);
  await requireIndependentAccountAccess(registryDb, otherUid);
  assert.throws(() => registry.exec('DELETE FROM recovery_account_erasure_denials'), /account-erasure-denial-immutable/);
  assert.equal(await acceptKindeAccountErasure(db, registryDb, { ...intent, receiptHash: '8'.repeat(64) }), false);

  sqlite.exec('DROP TRIGGER pause_application_acceptance');
  sqlite.prepare('UPDATE auth_principals SET auth_epoch=2 WHERE uid=?').run(identity.uid);
  assert.equal(await acceptKindeAccountErasure(db, registryDb, intent), true);
  assert.equal(sqlite.prepare('SELECT status FROM sync_subjects WHERE uid=?').get(identity.uid).status, 'withdrawn');
  assert.equal(sqlite.prepare('SELECT status FROM health_erasure_jobs WHERE uid=?').get(identity.uid).status, 'pending');
  assert.equal(registry.prepare('SELECT COUNT(*) AS n FROM recovery_account_erasure_denials').get().n, 1);
});

void test('account acceptance cannot use an independent deny from a different recovery generation', async (t) => {
  const { db, sqlite, attempt, identity, write } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  await write(db, identity);
  const intent = await recordKindeAccountErasureIntent(db, deletionRequestProof(attempt));
  const reopen = () => {
    recovery.sqlite.exec("UPDATE recovery_control SET mode='sealed', generation=generation+1");
    recovery.sqlite.exec("UPDATE recovery_control SET mode='open', generation=generation+1");
  };
  const denials = () => recovery.sqlite.prepare('SELECT COUNT(*) AS n FROM recovery_account_erasure_denials').get().n;
  const requests = () => sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_requests').get().n;
  const beforeWrite = d1For(recovery.sqlite, { beforeWrite(sql) {
    if (sql.includes('INSERT INTO recovery_account_erasure_denials')) reopen();
  } });
  await assert.rejects(acceptKindeAccountErasure(db, beforeWrite, intent), /kinde-erasure-request-unavailable/);
  assert.equal(denials(), 0);
  assert.equal(requests(), 0);
  const afterWrite = d1For(recovery.sqlite, { afterWrite(sql) {
    if (sql.includes('INSERT INTO recovery_account_erasure_denials')) reopen();
  } });
  await assert.rejects(acceptKindeAccountErasure(db, afterWrite, intent), /kinde-erasure-request-unavailable/);
  assert.equal(denials(), 1);
  assert.equal(requests(), 0);
  await assert.rejects(requireIndependentAccountAccess(recovery.db, identity.uid), /independent-recovery-fence-unavailable/);
  assert.equal(await acceptKindeAccountErasure(db, recovery.db, intent), true);
  assert.equal(requests(), 1);
  assert.equal(denials(), 1);
});
