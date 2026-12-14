import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { deriveKindeOwnerId } from '../../cloudflare/auth/kinde-owner-id.mjs';
import { recordKindeForegroundActivity } from '../../cloudflare/auth/kinde-foreground-activity.mjs';
import { recordKindeInactivityErasureIntent } from '../../cloudflare/jobs/kinde-inactivity-enqueue.mjs';
import { scanKindeInactivityEnqueueStep } from '../../cloudflare/jobs/kinde-inactivity-enqueue-scan.mjs';
import { runKindeInactivityEnqueueTick } from '../../cloudflare/jobs/kinde-inactivity-enqueue-scheduler.mjs';
import { readKindeInactivityCandidates } from '../../cloudflare/jobs/kinde-inactivity-candidates.mjs';
import { earliestKindeInactivityErasureAt } from '../../cloudflare/jobs/kinde-inactivity-time.mjs';
import healthErasureWorker from '../../cloudflare/jobs/health-erasure-worker.mjs';
import { runKindeAccountErasureAppStep } from '../../cloudflare/jobs/kinde-account-erasure-app-step.mjs';
import { runOneKindeAccountErasureStep } from '../../cloudflare/jobs/kinde-account-erasure-runner.mjs';
import { acceptKindeAccountErasure, recordKindeAccountErasureIntent } from '../../cloudflare/jobs/kinde-account-erasure-requests.mjs';
import { requireIndependentAccountAccess } from '../../cloudflare/recovery/account-erasure-denials.mjs';
import { issuer, d1For, deletionAttemptFixture, deletionRequestProof, openRecoveryFixture } from './cf06-kinde-erasure-fixture.mjs';

void test('inactivity enqueue fences fresh activity and live sessions, survives a lost reply and uses the common dispatcher', async (t) => {
  const { db, sqlite, identity, write, attempt } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  const clock = new DatabaseSync(':memory:');
  t.after(() => clock.close());
  let now = Date.now();
  const fmt = clock.prepare('SELECT strftime(?, ?) AS value');
  sqlite.function('strftime', (format, date) => fmt.get(format, date === 'now' ? new Date(now).toISOString() : date).value);
  await write(db, identity);
  const claims = { uid: identity.uid, fenceEpoch: 1, sessionHash: attempt.sessionHash,
    authenticated: true, csrfVerified: true, rateGatePassed: true };
  assert.deepEqual(await recordKindeForegroundActivity(db, claims), { outcome: 'recorded' });
  const due = earliestKindeInactivityErasureAt(now);
  now = due - 1;
  sqlite.exec("UPDATE kinde_inactivity_control SET mode='enabled', generation=2");
  assert.deepEqual((await readKindeInactivityCandidates(db)).candidates, []);
  now = due;
  const { candidates: [first] } = await readKindeInactivityCandidates(db);
  assert.ok(first);
  await assert.rejects(recordKindeInactivityErasureIntent(db, recovery.db, { ...first, eligibleAtMs: due - 1 }, 2), /invalid-kinde-inactivity-decision/);
  sqlite.exec("UPDATE kinde_inactivity_control SET mode='paused', generation=3");
  assert.equal(await recordKindeInactivityErasureIntent(db, recovery.db, first, 2), null);
  sqlite.exec("UPDATE kinde_inactivity_control SET mode='enabled', generation=4");
  const { candidates: [second] } = await readKindeInactivityCandidates(db);
  assert.ok(second);
  const liveHash = 'f'.repeat(64);
  sqlite.prepare('INSERT INTO auth_sessions (token_hash,uid,auth_epoch,csrf_hash,issued_at_ms,idle_expires_at_ms,absolute_expires_at_ms,revoked_at_ms) VALUES (?, ?, 1, ?, ?, ?, ?, NULL)')
    .run(liveHash, identity.uid, 'c'.repeat(64), now, now + 60_000, now + 120_000);
  assert.equal(await recordKindeInactivityErasureIntent(db, recovery.db, second, 2), null);
  assert.deepEqual(await recordKindeForegroundActivity(db, { ...claims, sessionHash: liveHash }), { outcome: 'recorded' });
  now += 120_001;
  assert.equal(await recordKindeInactivityErasureIntent(db, recovery.db, second, 2), null);
  now = earliestKindeInactivityErasureAt(due);
  const { candidates: [current] } = await readKindeInactivityCandidates(db);
  assert.ok(current);
  const lostAck = d1For(sqlite, { afterWrite(sql) {
    if (sql.includes('INSERT INTO kinde_account_erasure_intents')) throw Error('synthetic lost write reply');
  } });
  const intent = await recordKindeInactivityErasureIntent(lostAck, recovery.db, current, 2);
  assert.equal(intent.authenticatedAtMs, null);
  assert.deepEqual(intent.inactivity, { generation: 4, lastRecordedAtMs: due, eligibleAtMs: now });
  assert.equal(sqlite.prepare('SELECT status FROM auth_principals WHERE uid=?').get(identity.uid).status, 'disabled');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_requests').get().n, 0);
  assert.throws(() => sqlite.prepare("UPDATE auth_principals SET status='active', auth_epoch=2 WHERE uid=?").run(identity.uid),
    /kinde-account-erasure-request-retained/);
  sqlite.exec("UPDATE kinde_inactivity_control SET mode='paused', generation=5");
  assert.deepEqual(await recordKindeInactivityErasureIntent(db, recovery.db, current, 2), intent);
  assert.equal(await acceptKindeAccountErasure(db, recovery.db, { ...intent, inactivity: { ...intent.inactivity, generation: 5 } }), false);
  const beforeRequest = d1For(sqlite, { beforeWrite(sql) {
    if (sql.includes('INSERT INTO kinde_account_erasure_requests')) throw Error('synthetic unavailable application write');
  } });
  await assert.rejects(acceptKindeAccountErasure(beforeRequest, recovery.db, intent), /kinde-erasure-request-unavailable/);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_requests').get().n, 0);
  assert.equal(recovery.sqlite.prepare('SELECT COUNT(*) AS n FROM recovery_account_erasure_denials').get().n, 1);
  recovery.sqlite.exec("UPDATE recovery_control SET mode='sealed', generation=3");
  recovery.sqlite.exec("UPDATE recovery_control SET mode='open', generation=4");
  // The old intent may resume only because its exact irreversible deny exists.
  assert.deepEqual(await runOneKindeAccountErasureStep(db, recovery.db), {
    nextCursor: identity.uid, result: { outcome: 'accepted' },
  });
  await assert.rejects(requireIndependentAccountAccess(recovery.db, identity.uid), /independent-recovery-fence-unavailable/);
  assert.equal(sqlite.prepare('SELECT reauthenticated_at_ms FROM kinde_account_erasure_requests').get().reauthenticated_at_ms, null);
  assert.equal((await runKindeAccountErasureAppStep(db, recovery.db, intent)).outcome, 'progress');
  assert.equal((await runKindeAccountErasureAppStep(db, recovery.db, intent)).outcome, 'progress');
  assert.equal((await runKindeAccountErasureAppStep(db, recovery.db, intent)).outcome, 'application-complete');
});

void test('a never-used verified account can be frozen only after its due time, without a fake activity row', async (t) => {
  const { db, sqlite, identity, write } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  const clock = new DatabaseSync(':memory:');
  t.after(() => clock.close());
  const fmt = clock.prepare('SELECT strftime(?, ?) AS value');
  const created = sqlite.prepare('SELECT verified_at_ms FROM auth_principals WHERE uid=?').get(identity.uid).verified_at_ms;
  let now = Date.now();
  sqlite.function('strftime', (format, date) => fmt.get(format, date === 'now' ? new Date(now).toISOString() : date).value);
  await write(db, identity);
  sqlite.exec("UPDATE kinde_inactivity_control SET mode='enabled', generation=2");
  const due = earliestKindeInactivityErasureAt(created);
  now = due - 1;
  assert.deepEqual((await readKindeInactivityCandidates(db)).candidates, []);
  now = due;
  const { candidates: [candidate] } = await readKindeInactivityCandidates(db);
  assert.deepEqual(candidate, { uid: identity.uid, authEpoch: 1, generation: 2,
    lastRecordedAtMs: created, eligibleAtMs: due });
  const hash = 'e'.repeat(64);
  sqlite.prepare('INSERT INTO auth_sessions (token_hash,uid,auth_epoch,csrf_hash,issued_at_ms,idle_expires_at_ms,absolute_expires_at_ms,revoked_at_ms) VALUES (?, ?, 1, ?, ?, ?, ?, NULL)')
    .run(hash, identity.uid, 'c'.repeat(64), now, now + 60000, now + 60000);
  assert.equal(await recordKindeInactivityErasureIntent(db, recovery.db, candidate, 2), null);
  now += 60001;
  const lost = d1For(sqlite, { afterWrite(sql) {
    if (sql.includes('INSERT INTO kinde_account_erasure_intents')) throw Error('lost synthetic reply');
  } });
  const recorded = await recordKindeInactivityErasureIntent(lost, recovery.db, candidate, 2);
  assert.equal(recorded.inactivity.lastRecordedAtMs, created);
  assert.equal(recorded.inactivity.eligibleAtMs, due);
  assert.equal(sqlite.prepare('SELECT status FROM auth_principals WHERE uid=?').get(identity.uid).status, 'disabled');
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM kinde_account_activity').get().n, 0);
  assert.deepEqual(await recordKindeInactivityErasureIntent(db, recovery.db, candidate, 2), recorded);
  assert.equal(recovery.sqlite.prepare('SELECT count(*) AS n FROM recovery_account_erasure_denials').get().n, 0);
  assert.equal(await acceptKindeAccountErasure(db, recovery.db, recorded), true);
  assert.equal((await runKindeAccountErasureAppStep(db, recovery.db, recorded)).outcome, 'progress');
});

void test('a first foreground marker or a newer login fences a creation-based decision before commit', async (t) => {
  const { db, sqlite, identity, write } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  const clock = new DatabaseSync(':memory:');
  t.after(() => clock.close());
  const fmt = clock.prepare('SELECT strftime(?, ?) AS value');
  let now = Date.now();
  sqlite.function('strftime', (format, date) => fmt.get(format, date === 'now' ? new Date(now).toISOString() : date).value);
  await write(db, identity);
  const created = sqlite.prepare('SELECT verified_at_ms FROM auth_principals WHERE uid=?').get(identity.uid).verified_at_ms;
  now = earliestKindeInactivityErasureAt(created);
  sqlite.exec("UPDATE kinde_inactivity_control SET mode='enabled', generation=2");
  const { candidates: [candidate] } = await readKindeInactivityCandidates(db);
  const hash = 'f'.repeat(64);
  sqlite.prepare('INSERT INTO auth_sessions (token_hash,uid,auth_epoch,csrf_hash,issued_at_ms,idle_expires_at_ms,absolute_expires_at_ms,revoked_at_ms) VALUES (?, ?, 1, ?, ?, ?, ?, NULL)')
    .run(hash, identity.uid, 'c'.repeat(64), now, now + 60000, now + 60000);
  assert.equal(await recordKindeInactivityErasureIntent(db, recovery.db, candidate, 2), null);
  assert.deepEqual(await recordKindeForegroundActivity(db, { uid: identity.uid, fenceEpoch: 1, sessionHash: hash,
    authenticated: true, csrfVerified: true, rateGatePassed: true }), { outcome: 'recorded' });
  now += 60001;
  assert.equal(await recordKindeInactivityErasureIntent(db, recovery.db, candidate, 2), null);
  // Even an INSERT bypassing the selector is fenced by the SQL trigger.
  assert.throws(() => sqlite.prepare(`INSERT INTO kinde_account_erasure_intents
    (uid,auth_epoch,receipt_hash,reauthenticated_at_ms,confirmed_at_ms,inactivity_generation,inactivity_recorded_at_ms,inactivity_eligible_at_ms)
    VALUES (?,1,?,NULL,?,2,?,?)`).run(identity.uid, '8'.repeat(64), now, created, candidate.eligibleAtMs),
  /kinde-inactivity-intent-fenced/);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM kinde_account_erasure_intents').get().n, 0);
  assert.equal(sqlite.prepare('SELECT status FROM auth_principals WHERE uid=?').get(identity.uid).status, 'active');
});

void test('a reported intent insertion with a missing primary row is ambiguous and can recover', async t => {
  for (const origin of ['manual', 'inactivity']) {
    await t.test(origin, async t => {
      const { db, sqlite, identity, attempt, write } = await deletionAttemptFixture(t);
      const recovery = openRecoveryFixture(t);
      await write(db, identity);
      const proof = deletionRequestProof(attempt);
      let record = database => recordKindeAccountErasureIntent(database, proof);
      if (origin === 'inactivity') {
        // Seed an observation using the SQL clock, then let the session expire.
        const clock = new DatabaseSync(':memory:');
        t.after(() => clock.close());
        const fmt = clock.prepare('SELECT strftime(?, ?) AS value');
        let now = Date.now();
        sqlite.function('strftime', (format, date) => fmt.get(format, date === 'now' ? new Date(now).toISOString() : date).value);
        await recordKindeForegroundActivity(db, { uid: identity.uid, fenceEpoch: 1, sessionHash: attempt.sessionHash,
          authenticated: true, csrfVerified: true, rateGatePassed: true });
        now = earliestKindeInactivityErasureAt(now);
        sqlite.exec("UPDATE kinde_inactivity_control SET mode='enabled', generation=2");
        const { candidates: [candidate] } = await readKindeInactivityCandidates(db);
        assert.ok(candidate);
        record = database => recordKindeInactivityErasureIntent(database, recovery.db, candidate, 2);
      }
      const hidden = d1For(sqlite, { readFirst(sql, row) {
        return sql.includes('FROM kinde_account_erasure_intents') ? null : row;
      } });
      await assert.rejects(record(hidden), /unavailable/);
      const stored = sqlite.prepare('SELECT uid, receipt_hash FROM kinde_account_erasure_intents').all();
      assert.equal(stored.length, 1);
      const mismatch = d1For(sqlite, { readFirst(sql, row) {
        return row && sql.includes('FROM kinde_account_erasure_intents')
          ? { ...row, receipt_hash: '7'.repeat(64) } : row;
      } });
      await assert.rejects(record(mismatch), /unavailable/);
      const retried = await record(db);
      assert.equal(retried.uid, identity.uid);
      assert.equal(retried.receiptHash, stored[0].receipt_hash);
      assert.equal(sqlite.prepare('SELECT count(*) AS n FROM kinde_account_erasure_requests').get().n, 0);
      const hiddenRequest = d1For(sqlite, { readFirst(sql, row) {
        return sql.includes('FROM kinde_account_erasure_requests j') ? null : row;
      } });
      await assert.rejects(acceptKindeAccountErasure(hiddenRequest, recovery.db, retried), /unavailable/);
      assert.equal(sqlite.prepare('SELECT count(*) AS n FROM kinde_account_erasure_requests').get().n, 1);
      assert.equal(await acceptKindeAccountErasure(db, recovery.db, retried), true);
    });
  }
});

void test('inactivity cannot create a new independent denial from a stale recovery generation', async (t) => {
  const { db, sqlite, identity, write, attempt } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  const clock = new DatabaseSync(':memory:');
  t.after(() => clock.close());
  let now = Date.now();
  const fmt = clock.prepare('SELECT strftime(?, ?) AS value');
  sqlite.function('strftime', (format, date) => fmt.get(format, date === 'now' ? new Date(now).toISOString() : date).value);
  await write(db, identity);
  assert.deepEqual(await recordKindeForegroundActivity(db, {
    uid: identity.uid, fenceEpoch: 1, sessionHash: attempt.sessionHash,
    authenticated: true, csrfVerified: true, rateGatePassed: true,
  }), { outcome: 'recorded' });
  now = earliestKindeInactivityErasureAt(now);
  sqlite.exec("UPDATE kinde_inactivity_control SET mode='enabled', generation=2");
  const { candidates: [candidate] } = await readKindeInactivityCandidates(db);
  assert.ok(candidate);
  const reopen = () => {
    recovery.sqlite.exec("UPDATE recovery_control SET mode='sealed', generation=generation+1");
    recovery.sqlite.exec("UPDATE recovery_control SET mode='open', generation=generation+1");
  };
  await assert.rejects(recordKindeInactivityErasureIntent(db, recovery.db, candidate, null), /invalid-kinde-inactivity-decision/);
  await assert.rejects(recordKindeInactivityErasureIntent(db, db, candidate, 2), /invalid-kinde-inactivity-decision/);
  reopen();
  await assert.rejects(recordKindeInactivityErasureIntent(db, recovery.db, candidate, 2), /kinde-inactivity-decision-unavailable/);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_intents').get().n, 0);
  assert.equal(sqlite.prepare('SELECT status FROM auth_principals WHERE uid=?').get(identity.uid).status, 'active');

  // Synthetic fault: authorization changes after the application commit.
  // Even a committed freeze may not authorize a new deny in generation 6.
  const interrupted = d1For(sqlite, { afterWrite(sql) {
    if (sql.includes('INSERT INTO kinde_account_erasure_intents')) reopen();
  } });
  await assert.rejects(recordKindeInactivityErasureIntent(interrupted, recovery.db, candidate, 4), /kinde-inactivity-decision-unavailable/);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_intents').get().n, 1);
  assert.equal(sqlite.prepare('SELECT status FROM auth_principals WHERE uid=?').get(identity.uid).status, 'disabled');
  assert.deepEqual(await runOneKindeAccountErasureStep(db, recovery.db), {
    nextCursor: identity.uid, result: { outcome: 'blocked' },
  });
  assert.equal(recovery.sqlite.prepare('SELECT COUNT(*) AS n FROM recovery_account_erasure_denials').get().n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_requests').get().n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_erasure_targets').get().n, 1);
});

void test('the enqueue scanner processes one owner per step and keeps the unprocessed page suffix', async (t) => {
  const { db, sqlite, identity, write, attempt } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  const clock = new DatabaseSync(':memory:');
  t.after(() => clock.close());
  const fmt = clock.prepare('SELECT strftime(?, ?) AS value');
  let now = Date.now();
  sqlite.function('strftime', (format, date) => fmt.get(format, date === 'now' ? new Date(now).toISOString() : date).value);
  const secondSubject = 'kp_second-synthetic-scanner-user';
  const secondUid = await deriveKindeOwnerId(issuer, secondSubject);
  const secondHash = 'f'.repeat(64);
  sqlite.prepare("INSERT INTO auth_principals VALUES (?, 'active', ?, 1)").run(secondUid, now - 1000);
  sqlite.prepare('INSERT INTO auth_sessions (token_hash,uid,auth_epoch,csrf_hash,issued_at_ms,idle_expires_at_ms,absolute_expires_at_ms,revoked_at_ms) VALUES (?, ?, 1, ?, ?, ?, ?, NULL)')
    .run(secondHash, secondUid, 'c'.repeat(64), now - 1000, now + 30_000, now + 60_000);
  await write(db, identity);
  await write(db, { uid: secondUid, subject: secondSubject, authEpoch: 1 });
  for (const [uid, sessionHash] of [[identity.uid, attempt.sessionHash], [secondUid, secondHash]]) {
    assert.deepEqual(await recordKindeForegroundActivity(db, {
      uid, sessionHash, fenceEpoch: 1, authenticated: true, csrfVerified: true, rateGatePassed: true,
    }), { outcome: 'recorded' });
  }
  const marker = now;
  now = earliestKindeInactivityErasureAt(marker);
  const scan = (cursor = null) => scanKindeInactivityEnqueueStep(db, recovery.db, 2, 2, cursor);
  const intents = () => sqlite.prepare('SELECT uid FROM kinde_account_erasure_intents ORDER BY uid').all().map(row => row.uid);
  await assert.rejects(scan(), /enqueue-scanner-unavailable/);
  sqlite.exec("UPDATE kinde_inactivity_control SET mode='enabled', generation=2");
  const [firstUid, lastUid] = [identity.uid, secondUid].sort();
  const first = await scan();
  assert.deepEqual(first, { decision: 'recorded', nextCursor: {
    policyGeneration: 2, recoveryGeneration: 2, after: { uid: firstUid, lastRecordedAtMs: marker },
  } });
  assert.deepEqual(intents(), [firstUid]);
  await assert.rejects(scan({ ...first.nextCursor, policyGeneration: 1 }), /enqueue-scanner-unavailable/);
  await assert.rejects(scanKindeInactivityEnqueueStep(db, recovery.db, 2, 4), /independent-recovery-fence-unavailable/);
  assert.deepEqual(intents(), [firstUid]);
  assert.deepEqual(await scan(first.nextCursor), { decision: 'recorded', nextCursor: null });
  assert.deepEqual(intents(), [firstUid, lastUid]);
  assert.deepEqual(await scan(), { decision: 'none', nextCursor: null });
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_requests').get().n, 0);
  assert.equal(recovery.sqlite.prepare('SELECT COUNT(*) AS n FROM recovery_account_erasure_denials').get().n, 0);
});

void test('durable inactivity enqueue crosses full pages of ineligible owners without skipping or duplicating decisions', async (t) => {
  const { db, sqlite, write, identity } = await deletionAttemptFixture(t);
  // The fixture's seed is not part of this synthetic population.
  sqlite.prepare("UPDATE auth_principals SET status='disabled' WHERE uid=?").run(identity.uid);
  const recovery = openRecoveryFixture(t);
  const clock = new DatabaseSync(':memory:');
  t.after(() => clock.close());
  const fmt = clock.prepare('SELECT strftime(?, ?) AS value');
  let now = Date.now();
  sqlite.function('strftime', (format, date) => fmt.get(format,
    date === 'now' ? new Date(now).toISOString() : date).value);

  const insertPrincipal = sqlite.prepare("INSERT INTO auth_principals VALUES (?, 'active', ?, 1)");
  const insertSession = sqlite.prepare('INSERT INTO auth_sessions (token_hash,uid,auth_epoch,csrf_hash,issued_at_ms,idle_expires_at_ms,absolute_expires_at_ms,revoked_at_ms) VALUES (?, ?, 1, ?, ?, ?, ?, NULL)');
  const owners = [];
  for (let index = 0; index < 35; index += 1) {
    const subject = `kp_synthetic-scanner-page-${index}`;
    const uid = await deriveKindeOwnerId(issuer, subject);
    const sessionHash = createHash('sha256').update(subject).digest('hex');
    insertPrincipal.run(uid, now);
    insertSession.run(sessionHash, uid, 'c'.repeat(64), now, now + 30_000, now + 60_000);
    await write(db, { uid, subject, authEpoch: 1 });
    assert.deepEqual(await recordKindeForegroundActivity(db, {
      uid, sessionHash, fenceEpoch: 1, authenticated: true, csrfVerified: true, rateGatePassed: true,
    }), { outcome: 'recorded' });
    owners.push(uid);
  }
  owners.sort();
  const eligible = [owners[16], owners[17], owners[34]];
  const disable = sqlite.prepare("UPDATE auth_principals SET status='disabled' WHERE uid=?");
  for (const uid of owners) if (!eligible.includes(uid)) disable.run(uid);

  const marker = now;
  now = earliestKindeInactivityErasureAt(marker);
  sqlite.exec("UPDATE kinde_inactivity_control SET mode='enabled', generation=2");
  const tick = (database = db) => runKindeInactivityEnqueueTick(database, recovery.db, 2);
  const checkpoint = () => ({ ...sqlite.prepare(
    'SELECT cursor_uid, cursor_last_recorded_at_ms FROM kinde_inactivity_enqueue_checkpoint',
  ).get() });
  const intents = () => sqlite.prepare('SELECT uid FROM kinde_account_erasure_intents ORDER BY uid')
    .all().map(row => row.uid);

  assert.deepEqual(await tick(), { outcome: 'checkpointed', decision: 'none', endOfSweep: false });
  assert.deepEqual(checkpoint(), { cursor_uid: owners[15], cursor_last_recorded_at_ms: marker });
  assert.deepEqual(intents(), []);

  assert.deepEqual(await tick(), { outcome: 'checkpointed', decision: 'recorded', endOfSweep: false });
  assert.deepEqual(checkpoint(), { cursor_uid: owners[16], cursor_last_recorded_at_ms: marker });
  assert.deepEqual(intents(), [owners[16]]);

  const lostCheckpointAck = d1For(sqlite, { afterWrite(sql) {
    if (sql.includes('UPDATE kinde_inactivity_enqueue_checkpoint') && sql.includes('SET cursor_uid')) {
      throw Error('synthetic lost checkpoint acknowledgement');
    }
  } });
  assert.deepEqual(await tick(lostCheckpointAck),
    { outcome: 'checkpointed', decision: 'recorded', endOfSweep: false });
  assert.deepEqual(checkpoint(), { cursor_uid: owners[32], cursor_last_recorded_at_ms: marker });
  assert.deepEqual(intents(), [owners[16], owners[17]]);

  assert.deepEqual(await tick(), { outcome: 'checkpointed', decision: 'recorded', endOfSweep: true });
  assert.deepEqual(checkpoint(), { cursor_uid: null, cursor_last_recorded_at_ms: null });
  assert.deepEqual(intents(), [...eligible].sort());
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM health_erasure_jobs').get().n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_requests').get().n, 0);
  assert.equal(recovery.sqlite.prepare('SELECT COUNT(*) AS n FROM recovery_account_erasure_denials').get().n, 0);
});

void test('enqueue scanning does not report progress on a policy change or an ambiguous decision', async (t) => {
  const { db, sqlite, identity, write, attempt } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  const clock = new DatabaseSync(':memory:');
  t.after(() => clock.close());
  const fmt = clock.prepare('SELECT strftime(?, ?) AS value');
  let now = Date.now();
  sqlite.function('strftime', (format, date) => fmt.get(format, date === 'now' ? new Date(now).toISOString() : date).value);
  await write(db, identity);
  assert.deepEqual(await recordKindeForegroundActivity(db, {
    uid: identity.uid, sessionHash: attempt.sessionHash, fenceEpoch: 1,
    authenticated: true, csrfVerified: true, rateGatePassed: true,
  }), { outcome: 'recorded' });
  now = earliestKindeInactivityErasureAt(now);
  sqlite.exec("UPDATE kinde_inactivity_control SET mode='enabled', generation=2");
  const liveHash = 'f'.repeat(64);
  const concurrentVisit = d1For(sqlite, { beforeWrite(sql) {
    if (sql.includes('INSERT INTO kinde_account_erasure_intents')) {
      sqlite.prepare('INSERT INTO auth_sessions (token_hash,uid,auth_epoch,csrf_hash,issued_at_ms,idle_expires_at_ms,absolute_expires_at_ms,revoked_at_ms) VALUES (?, ?, 1, ?, ?, ?, ?, NULL)')
        .run(liveHash, identity.uid, 'c'.repeat(64), now, now + 60_000, now + 120_000);
    }
  } });
  assert.deepEqual(await scanKindeInactivityEnqueueStep(concurrentVisit, recovery.db, 2, 2),
    { decision: 'not-recorded', nextCursor: null });
  assert.equal(sqlite.prepare('SELECT status FROM auth_principals').get().status, 'active');
  now += 120_001;
  const paused = d1For(sqlite, { beforeWrite(sql) {
    if (sql.includes('INSERT INTO kinde_account_erasure_intents')) {
      sqlite.exec("UPDATE kinde_inactivity_control SET mode='paused', generation=3");
    }
  } });
  await assert.rejects(scanKindeInactivityEnqueueStep(paused, recovery.db, 2, 2), /enqueue-scanner-unavailable/);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_intents').get().n, 0);
  sqlite.exec("UPDATE kinde_inactivity_control SET mode='enabled', generation=4");
  const hidden = d1For(sqlite, { readFirst(sql, row) {
    return sql.includes('FROM kinde_account_erasure_intents') ? null : row;
  } });
  await assert.rejects(scanKindeInactivityEnqueueStep(hidden, recovery.db, 4, 2), /decision-unavailable/);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_intents').get().n, 1);
  assert.equal(sqlite.prepare('SELECT status FROM auth_principals').get().status, 'disabled');
  assert.deepEqual(await scanKindeInactivityEnqueueStep(db, recovery.db, 4, 2),
    { decision: 'none', nextCursor: null });
  assert.deepEqual(await runOneKindeAccountErasureStep(db, recovery.db),
    { nextCursor: identity.uid, result: { outcome: 'accepted' } });
});

void test('the enqueue scheduler fences expired leases and recovers an exact lost checkpoint acknowledgement', async (t) => {
  const { db, sqlite, identity, write, attempt } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  const clock = new DatabaseSync(':memory:');
  t.after(() => clock.close());
  const fmt = clock.prepare('SELECT strftime(?, ?) AS value');
  let now = Date.now();
  sqlite.function('strftime', (format, date) => fmt.get(format, date === 'now' ? new Date(now).toISOString() : date).value);
  await write(db, identity);
  assert.deepEqual(await recordKindeForegroundActivity(db, {
    uid: identity.uid, sessionHash: attempt.sessionHash, fenceEpoch: 1,
    authenticated: true, csrfVerified: true, rateGatePassed: true,
  }), { outcome: 'recorded' });
  now = earliestKindeInactivityErasureAt(now);
  const checkpoint = () => ({ ...sqlite.prepare('SELECT * FROM kinde_inactivity_enqueue_checkpoint').get() });
  const diagnostic = () => ({ ...sqlite.prepare('SELECT * FROM kinde_inactivity_scan_checkpoint').get() });
  const initial = checkpoint(), diagnosticInitial = diagnostic();
  const tick = (database = db, pin = 2) => runKindeInactivityEnqueueTick(database, recovery.db, pin);
  assert.deepEqual(await tick(), { outcome: 'not-claimed' });
  assert.deepEqual(checkpoint(), initial);
  sqlite.exec("UPDATE kinde_inactivity_control SET mode='enabled', generation=2");
  const lostClaim = d1For(sqlite, { afterFirst(sql) {
    if (sql.includes('RETURNING policy_generation')) throw Error('synthetic lost claim');
  } });
  await assert.rejects(tick(lostClaim), /synthetic lost claim/);
  assert.deepEqual(await tick(), { outcome: 'not-claimed' });
  now += 60_001;
  const expired = d1For(sqlite, { beforeWrite(sql) {
    if (sql.includes('INSERT INTO kinde_account_erasure_intents')) now += 60_001;
  } });
  assert.deepEqual(await tick(expired), { outcome: 'contended' });
  assert.equal(sqlite.prepare('SELECT status FROM auth_principals').get().status, 'active');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_intents').get().n, 0);
  assert.equal(checkpoint().cursor_uid, null);
  const lostCheckpoint = d1For(sqlite, { afterWrite(sql) {
    if (sql.includes('UPDATE kinde_inactivity_enqueue_checkpoint') && sql.includes('SET cursor_uid')) {
      throw Error('synthetic lost checkpoint');
    }
  } });
  assert.deepEqual(await tick(lostCheckpoint), { outcome: 'checkpointed', decision: 'recorded', endOfSweep: true });
  assert.equal(checkpoint().lease_until_ms, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_intents').get().n, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_requests').get().n, 0);
  assert.equal(recovery.sqlite.prepare('SELECT COUNT(*) AS n FROM recovery_account_erasure_denials').get().n, 0);
  assert.deepEqual(diagnostic(), diagnosticInitial);
  recovery.sqlite.exec("UPDATE recovery_control SET mode='sealed', generation=3");
  recovery.sqlite.exec("UPDATE recovery_control SET mode='open', generation=4");
  const before = checkpoint();
  await assert.rejects(tick(), /independent-recovery-fence-unavailable/);
  assert.deepEqual(checkpoint(), before);
  assert.deepEqual(await tick(db, 4), { outcome: 'checkpointed', decision: 'none', endOfSweep: true });
  assert.equal(checkpoint().recovery_generation, 4);
  assert.throws(() => sqlite.exec('DELETE FROM kinde_inactivity_enqueue_checkpoint'), /enqueue-checkpoint-immutable/);
});

void test('scheduled enqueue needs two exact opt-ins and a recovery pin, then freezes at most one owner without cleanup', async (t) => {
  const { db, sqlite, identity, write, attempt } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  const clock = new DatabaseSync(':memory:');
  t.after(() => clock.close());
  const fmt = clock.prepare('SELECT strftime(?, ?) AS value');
  let now = Date.now();
  sqlite.function('strftime', (format, date) => fmt.get(format, date === 'now' ? new Date(now).toISOString() : date).value);
  await write(db, identity);
  assert.deepEqual(await recordKindeForegroundActivity(db, {
    uid: identity.uid, sessionHash: attempt.sessionHash, fenceEpoch: 1,
    authenticated: true, csrfVerified: true, rateGatePassed: true,
  }), { outcome: 'recorded' });
  now = earliestKindeInactivityErasureAt(now);
  const checkpoint = () => ({ ...sqlite.prepare('SELECT * FROM kinde_inactivity_enqueue_checkpoint').get() });
  const initial = checkpoint();
  const diagnostic = { ...sqlite.prepare('SELECT * FROM kinde_inactivity_scan_checkpoint').get() };
  const env = { CF06_ERASURE_RUN_ENABLED: 'enabled', CF06_ERASURE_RUN_MODE: 'inactivity-enqueue',
    CF06_INACTIVITY_ENQUEUE_ENABLED: 'enabled', CF06_RECOVERY_GENERATION: '2',
    DB: db, RECOVERY_DB: recovery.db };
  assert.deepEqual(await healthErasureWorker.scheduled({}, env), { outcome: 'not-claimed' });
  assert.deepEqual(checkpoint(), initial);
  sqlite.exec("UPDATE kinde_inactivity_control SET mode='enabled', generation=2");
  await assert.rejects(healthErasureWorker.scheduled({}, {
    ...env, CF06_RECOVERY_GENERATION: '1',
  }), /independent-recovery-fence-unavailable/);
  assert.deepEqual(checkpoint(), initial);
  assert.deepEqual(await healthErasureWorker.scheduled({}, env),
    { outcome: 'checkpointed', decision: 'recorded', endOfSweep: true });
  assert.equal(sqlite.prepare('SELECT status FROM auth_principals WHERE uid=?').get(identity.uid).status, 'disabled');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_intents').get().n, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_requests').get().n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM health_erasure_jobs').get().n, 0);
  assert.equal(recovery.sqlite.prepare('SELECT COUNT(*) AS n FROM recovery_account_erasure_denials').get().n, 0);
  assert.deepEqual({ ...sqlite.prepare('SELECT * FROM kinde_inactivity_scan_checkpoint').get() }, diagnostic);
  assert.equal(sqlite.prepare('SELECT turn FROM erasure_dispatch_control').get().turn, 0);
  assert.deepEqual(await healthErasureWorker.scheduled({}, env),
    { outcome: 'checkpointed', decision: 'none', endOfSweep: true });
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_intents').get().n, 1);
});

void test('scheduled inactivity enqueue fails closed at every D1 quota boundary and resumes without duplicate intents', async (t) => {
  async function fixture(scope) {
    const { sqlite, db, identity, write, attempt } = await deletionAttemptFixture(scope);
    const recovery = openRecoveryFixture(scope);
    const clock = new DatabaseSync(':memory:');
    scope.after(() => clock.close());
    const fmt = clock.prepare('SELECT strftime(?, ?) AS value');
    let now = Date.now();
    sqlite.function('strftime', (format, date) => fmt.get(format,
      date === 'now' ? new Date(now).toISOString() : date).value);
    await write(db, identity);
    assert.deepEqual(await recordKindeForegroundActivity(db, {
      uid: identity.uid, sessionHash: attempt.sessionHash, fenceEpoch: 1,
      authenticated: true, csrfVerified: true, rateGatePassed: true,
    }), { outcome: 'recorded' });
    now = earliestKindeInactivityErasureAt(now);
    sqlite.exec("UPDATE kinde_inactivity_control SET mode='enabled', generation=2");

    const calls = [];
    let failFrom = Infinity;
    function guarded(source, database) {
      return {
        withSession(policy) {
          const session = source.withSession(policy);
          return { prepare(sql) {
            function wrap(statement) {
              return { bind(...args) { return wrap(statement.bind(...args)); },
                ...Object.fromEntries(['first', 'all', 'run'].map(method => [method, async () => {
                calls.push({ database, method, sql });
                if (calls.length >= failFrom) throw Error('synthetic D1 Free quota exceeded');
                return await statement[method]();
              }])) };
            }
            return wrap(session.prepare(sql));
          } };
        },
      };
    }
    const env = {
      CF06_ERASURE_RUN_ENABLED: 'enabled', CF06_ERASURE_RUN_MODE: 'inactivity-enqueue',
      CF06_INACTIVITY_ENQUEUE_ENABLED: 'enabled', CF06_RECOVERY_GENERATION: '2',
      DB: guarded(db, 'primary'), RECOVERY_DB: guarded(recovery.db, 'recovery'),
    };
    const checkpoint = () => ({ ...sqlite.prepare('SELECT * FROM kinde_inactivity_enqueue_checkpoint').get() });
    return {
      sqlite, recovery, identity, calls, env, checkpoint,
      failAt(index) { calls.length = 0; failFrom = index; },
      afterQuotaReset() {
        calls.length = 0;
        failFrom = Infinity;
        // D1 Free daily allowances reset at midnight UTC; also expire the
        // existing 60-second lease before allowing the next scheduled tick.
        now += 24 * 60 * 60 * 1000 + 60_001;
      },
    };
  }

  let successfulStatements = 0;
  await t.test('successful bounded tick establishes the SQL operation budget', async (scope) => {
    const f = await fixture(scope);
    assert.deepEqual(await healthErasureWorker.scheduled({}, f.env),
      { outcome: 'checkpointed', decision: 'recorded', endOfSweep: true });
    assert.equal(f.calls.filter(c => c.method === 'all').length, 1);
    assert.ok(f.calls.some(c => c.database === 'primary'));
    assert.ok(f.calls.some(c => c.database === 'recovery'));
    assert.equal(f.calls.filter(c => c.method === 'run' && c.sql.includes('INSERT INTO kinde_account_erasure_intents')).length, 1);
    assert.ok(f.calls.length > 0 && f.calls.length <= 24);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_intents').get().n, 1);
    successfulStatements = f.calls.length;
  });

  // Each failure starts from a fresh valid schema. The injected D1 outage is
  // persistent after the boundary, like a Free daily quota exhaustion.
  for (let at = 1; at <= successfulStatements; at++) {
    await t.test(`quota exhausted at D1 operation ${at}`, async (scope) => {
      const f = await fixture(scope);
      const diagnostic = { ...f.sqlite.prepare('SELECT * FROM kinde_inactivity_scan_checkpoint').get() };
      f.failAt(at);
      await assert.rejects(healthErasureWorker.scheduled({}, f.env));
      assert.ok(f.calls.length >= at);
      const intentCount = f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_intents').get().n;
      assert.ok(intentCount === 0 || intentCount === 1);
      assert.equal(f.sqlite.prepare('SELECT status FROM auth_principals WHERE uid=?').get(f.identity.uid).status,
        intentCount === 1 ? 'disabled' : 'active');
      if (intentCount === 0) assert.equal(f.checkpoint().cursor_uid, null);
      assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_requests').get().n, 0);
      assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM health_erasure_jobs').get().n, 0);
      assert.equal(f.recovery.sqlite.prepare('SELECT COUNT(*) AS n FROM recovery_account_erasure_denials').get().n, 0);
      assert.deepEqual({ ...f.sqlite.prepare('SELECT * FROM kinde_inactivity_scan_checkpoint').get() }, diagnostic);
      // A non-acknowledged tick may have committed its intent or checkpoint.
      // A later healthy invocation must reconcile that durable state exactly.
      f.afterQuotaReset();
      const retry = await healthErasureWorker.scheduled({}, f.env);
      assert.equal(retry.outcome, 'checkpointed');
      assert.equal(f.checkpoint().lease_until_ms, 0);
      assert.equal(f.sqlite.prepare('SELECT status FROM auth_principals WHERE uid=?').get(f.identity.uid).status,
        'disabled');
      assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_intents').get().n, 1);
      assert.equal(f.recovery.sqlite.prepare('SELECT COUNT(*) AS n FROM recovery_account_erasure_denials').get().n, 0);
    });
  }
});
