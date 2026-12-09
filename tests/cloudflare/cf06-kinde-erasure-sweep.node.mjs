import { strict as assert } from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { saveKindeDeletionAttempt } from '../../cloudflare/auth/kinde-deletion-attempts.mjs';
import { deriveKindeOwnerId } from '../../cloudflare/auth/kinde-owner-id.mjs';
import healthErasureWorker from '../../cloudflare/jobs/health-erasure-worker.mjs';
import { runKindeAccountErasureAppStep } from '../../cloudflare/jobs/kinde-account-erasure-app-step.mjs';
import { runOneKindeAccountErasureStep } from '../../cloudflare/jobs/kinde-account-erasure-runner.mjs';
import { runKindeAccountErasureSweepTick } from '../../cloudflare/jobs/kinde-account-erasure-scheduler.mjs';
import { acceptKindeAccountErasure, recordKindeAccountErasureIntent } from '../../cloudflare/jobs/kinde-account-erasure-requests.mjs';
import { requireIndependentAccountAccess } from '../../cloudflare/recovery/account-erasure-denials.mjs';
import { D1_NOW_MS } from '../../cloudflare/sql/d1-time.mjs';
import { issuer, subject, d1For, deletionAttemptFixture, deletionRequestProof, openRecoveryFixture } from './cf06-kinde-erasure-fixture.mjs';

void test('application erasure drains only the requesting owner’s sessions and attempts within one bounded step', async (t) => {
  const { db, sqlite, attempt, identity, write } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  const proof = deletionRequestProof(attempt);
  await write(db, identity);
  const intent = await recordKindeAccountErasureIntent(db, proof);
  await assert.rejects(runKindeAccountErasureAppStep(db, recovery.db, intent), /independent-recovery-fence-unavailable/);
  await saveKindeDeletionAttempt(db, attempt);
  const foreignUid = await deriveKindeOwnerId(issuer, 'kp_independent-session');
  const issuedAt = Date.now() - 1000;
  sqlite.prepare("INSERT INTO auth_principals VALUES (?, 'active', ?, 1)").run(foreignUid, issuedAt);
  const addSession = sqlite.prepare('INSERT INTO auth_sessions (token_hash,uid,auth_epoch,csrf_hash,issued_at_ms,idle_expires_at_ms,absolute_expires_at_ms,revoked_at_ms) VALUES (?, ?, 1, ?, ?, ?, ?, NULL)');
  for (let i = 0; i < 18; i += 1) {
    addSession.run(i.toString(16).padStart(64, '0'), identity.uid, 'c'.repeat(64),
      issuedAt, issuedAt + 30_000, issuedAt + 60_000);
  }
  addSession.run('f'.repeat(64), foreignUid, 'c'.repeat(64), issuedAt, issuedAt + 30_000, issuedAt + 60_000);
  const activity = sqlite.prepare(`INSERT INTO kinde_account_activity
    (uid, first_observed_at_ms, last_recorded_at_ms) VALUES (?, ${D1_NOW_MS}, ${D1_NOW_MS})`);
  activity.run(identity.uid);
  activity.run(foreignUid);
  assert.equal(await acceptKindeAccountErasure(db, recovery.db, intent), true);

  const exactCount = sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions WHERE uid=?');
  assert.deepEqual(await runKindeAccountErasureAppStep(db, recovery.db, intent), { outcome: 'progress', removed: 16 });
  assert.equal(exactCount.get(identity.uid).n, 4);
  assert.deepEqual(await runKindeAccountErasureAppStep(db, recovery.db, intent), { outcome: 'progress', removed: 4 });
  assert.deepEqual(await runKindeAccountErasureAppStep(db, recovery.db, intent), { outcome: 'progress', removed: 1 });
  assert.deepEqual(await runKindeAccountErasureAppStep(db, recovery.db, intent), { outcome: 'progress', removed: 1 });
  assert.deepEqual(await runKindeAccountErasureAppStep(db, recovery.db, intent), { outcome: 'application-complete' });
  const ownerActivity = sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_activity WHERE uid=?');
  assert.equal(ownerActivity.get(identity.uid).n, 0);
  assert.equal(ownerActivity.get(foreignUid).n, 1);
  assert.equal(exactCount.get(identity.uid).n, 0);
  assert.equal(exactCount.get(foreignUid).n, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_erasure_targets').get().n, 1);
});

void test('alternating lanes advance a health account only with the real SQL erasure proof and independent terminal floor', async (t) => {
  const { db, sqlite, attempt, identity, write } = await deletionAttemptFixture(t);
  const advance = controlSchedulerClock(t, sqlite);
  const recovery = openRecoveryFixture(t);
  const proof = deletionRequestProof(attempt);
  await write(db, identity);
  const intent = await recordKindeAccountErasureIntent(db, proof);
  sqlite.prepare("INSERT INTO sync_subjects(uid,status,consent_revision,fence_epoch) VALUES (?,'active',1,1)").run(identity.uid);
  sqlite.prepare('INSERT INTO sync_state(uid,revision) VALUES (?,0)').run(identity.uid);
  sqlite.prepare("INSERT INTO health_consent_acceptances VALUES (?,1,'privacy-v1','terms-v1',?,1)")
    .run(identity.uid, Date.now());
  recovery.sqlite.prepare("INSERT INTO recovery_owner_fences VALUES (?, 'pending', 0, 1, 0, 1)").run(identity.uid);
  recovery.sqlite.prepare("UPDATE recovery_owner_fences SET status='active', consent_revision=1, change_seq=2 WHERE uid=?").run(identity.uid);
  assert.equal(await acceptKindeAccountErasure(db, recovery.db, intent), true);
  assert.deepEqual(await runKindeAccountErasureAppStep(db, recovery.db, intent), { outcome: 'progress', removed: 2 });
  assert.deepEqual(await runKindeAccountErasureAppStep(db, recovery.db, intent), { outcome: 'health-pending' });

  const env = { DB: db, RECOVERY_DB: recovery.db, CF06_ERASURE_RUN_ENABLED: 'enabled', CF06_RECOVERY_GENERATION: '2',
    CF06_ERASURE_RUN_MODE: 'alternating-application' };
  assert.deepEqual(await healthErasureWorker.scheduled(null, env), { outcome: 'awaiting-keys' });
  assert.deepEqual(await healthErasureWorker.scheduled(null, env), {
    outcome: 'checkpointed', result: { outcome: 'health-pending' },
  });
  sqlite.exec('UPDATE health_erasure_jobs SET lease_until_ms=1');
  assert.deepEqual(await healthErasureWorker.scheduled(null, env), { outcome: 'complete', keyDisposition: 'never-issued' });
  assert.deepEqual(await healthErasureWorker.scheduled(null, env), {
    outcome: 'checkpointed', result: { outcome: 'idle' },
  });
  assert.deepEqual(await healthErasureWorker.scheduled(null, env), { outcome: 'idle' });
  assert.deepEqual(await healthErasureWorker.scheduled(null, env), {
    outcome: 'checkpointed', result: { outcome: 'deferred' },
  });
  advance(60_000);
  assert.deepEqual(await healthErasureWorker.scheduled(null, env), { outcome: 'idle' });
  assert.deepEqual(await healthErasureWorker.scheduled(null, env), {
    outcome: 'checkpointed', result: { outcome: 'idle' },
  });
  assert.deepEqual(await healthErasureWorker.scheduled(null, env), { outcome: 'idle' });
  assert.deepEqual(await healthErasureWorker.scheduled(null, env), {
    outcome: 'checkpointed', result: { outcome: 'application-complete' },
  });
  assert.equal(recovery.sqlite.prepare('SELECT finalized FROM recovery_erasure_cutoffs').get().finalized, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_completions').get().n, 0);
});

void test('account erasure recovers a committed consent whose independent floor is still pending', async (t) => {
  const { db, sqlite, attempt, identity, write } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  await write(db, identity);
  const intent = await recordKindeAccountErasureIntent(db, deletionRequestProof(attempt));
  sqlite.prepare("INSERT INTO sync_subjects(uid,status,consent_revision,fence_epoch) VALUES (?,'active',1,1)").run(identity.uid);
  sqlite.prepare('INSERT INTO sync_state(uid,revision) VALUES (?,0)').run(identity.uid);
  sqlite.prepare("INSERT INTO health_consent_acceptances VALUES (?,1,'privacy-v1','terms-v1',?,1)")
    .run(identity.uid, Date.now());
  const otherUid = await deriveKindeOwnerId(issuer, 'kp_pending_other');
  const enroll = recovery.sqlite.prepare("INSERT INTO recovery_owner_fences VALUES (?, 'pending', 0, 1, 0, 1)");
  enroll.run(identity.uid);
  enroll.run(otherUid);
  const floor = recovery.sqlite.prepare('SELECT status, consent_revision, change_seq FROM recovery_owner_fences WHERE uid=?');
  assert.equal(await acceptKindeAccountErasure(db, recovery.db, intent), true);
  assert.deepEqual({ ...floor.get(identity.uid) }, { status: 'pending', consent_revision: 0, change_seq: 1 });
  assert.deepEqual(await runKindeAccountErasureAppStep(db, recovery.db, intent), { outcome: 'progress', removed: 2 });
  recovery.sqlite.exec("UPDATE recovery_control SET mode='sealed', generation=3");
  await assert.rejects(runKindeAccountErasureAppStep(db, recovery.db, intent), /independent-recovery-fence-unavailable/);
  assert.equal(floor.get(identity.uid).status, 'pending');
  recovery.sqlite.exec("UPDATE recovery_control SET mode='open', generation=4");
  const lostReply = d1For(recovery.sqlite, { afterWrite(sql) {
    if (sql.includes('UPDATE recovery_owner_fences')) throw new Error('synthetic floor ACK lost');
  } });
  assert.deepEqual(await runKindeAccountErasureAppStep(db, lostReply, intent), { outcome: 'health-pending' });
  assert.deepEqual({ ...floor.get(identity.uid) }, { status: 'blocked', consent_revision: 1, change_seq: 2 });
  assert.deepEqual({ ...floor.get(otherUid) }, { status: 'pending', consent_revision: 0, change_seq: 1 });
  assert.deepEqual(await runKindeAccountErasureAppStep(db, recovery.db, intent), { outcome: 'health-pending' });
  assert.equal(floor.get(identity.uid).change_seq, 2);
  await assert.rejects(requireIndependentAccountAccess(recovery.db, identity.uid), /independent-recovery-fence-unavailable/);
  const env = { DB: db, RECOVERY_DB: recovery.db, CF06_ERASURE_RUN_ENABLED: 'enabled', CF06_RECOVERY_GENERATION: '4' };
  assert.deepEqual(await healthErasureWorker.scheduled(null, env), { outcome: 'awaiting-keys' });
  sqlite.exec('UPDATE health_erasure_jobs SET lease_until_ms=1');
  assert.deepEqual(await healthErasureWorker.scheduled(null, env), { outcome: 'complete', keyDisposition: 'never-issued' });
  assert.deepEqual(await runKindeAccountErasureAppStep(db, recovery.db, intent), { outcome: 'application-complete' });
  assert.equal(recovery.sqlite.prepare('SELECT finalized FROM recovery_erasure_cutoffs').get().finalized, 1);
});

void test('dispatcher recovers a durable intent without a live session and never claims terminal erasure', async (t) => {
  const { db, sqlite, attempt, identity, write } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  await write(db, identity);
  const intent = await recordKindeAccountErasureIntent(db, deletionRequestProof(attempt));
  assert.ok(intent);
  sqlite.prepare('DELETE FROM auth_sessions WHERE uid=?').run(identity.uid);
  const lostReply = d1For(recovery.sqlite, { afterWrite(sql) {
    if (sql.includes('INSERT INTO recovery_account_erasure_denials')) throw new Error('synthetic lost denial reply');
  } });
  assert.deepEqual(await runOneKindeAccountErasureStep(db, lostReply), {
    nextCursor: identity.uid, result: { outcome: 'accepted' },
  });
  assert.equal(sqlite.prepare('SELECT status FROM auth_principals WHERE uid=?').get(identity.uid).status, 'disabled');
  await assert.rejects(requireIndependentAccountAccess(recovery.db, identity.uid), /independent-recovery-fence-unavailable/);
  assert.deepEqual(await runOneKindeAccountErasureStep(db, recovery.db, identity.uid), {
    nextCursor: null, result: { outcome: 'idle' },
  });
  assert.deepEqual(await runOneKindeAccountErasureStep(db, recovery.db), {
    nextCursor: identity.uid, result: { outcome: 'application-complete' },
  });
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_completions').get().n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_erasure_targets').get().n, 1);
  await assert.rejects(runOneKindeAccountErasureStep(db, recovery.db, 'invalid'), /invalid-kinde-erasure-runner-cursor/);
  await assert.rejects(runOneKindeAccountErasureStep(db, db), /kinde-erasure-runner-unavailable/);
});

void test('a blocked intent does not starve the next owner and a new sweep retries it', async (t) => {
  const { db, sqlite, attempt, identity, write } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  await write(db, identity);
  assert.ok(await recordKindeAccountErasureIntent(db, deletionRequestProof(attempt)));
  const secondSubject = 'kp_synthetic-second-intent';
  const secondUid = await deriveKindeOwnerId(issuer, secondSubject);
  const issued = Date.now() - 1000;
  sqlite.prepare("INSERT INTO auth_principals VALUES (?, 'active', ?, 1)").run(secondUid, issued);
  const secondSession = '8'.repeat(64);
  sqlite.prepare('INSERT INTO auth_sessions (token_hash,uid,auth_epoch,csrf_hash,issued_at_ms,idle_expires_at_ms,absolute_expires_at_ms,revoked_at_ms) VALUES (?, ?, 1, ?, ?, ?, ?, NULL)')
    .run(secondSession, secondUid, '7'.repeat(64), issued, issued + 30_000, issued + 60_000);
  await write(db, { uid: secondUid, subject: secondSubject, authEpoch: 1 });
  assert.ok(await recordKindeAccountErasureIntent(db, {
    ...deletionRequestProof({ ...attempt, uid: secondUid, sessionHash: secondSession }),
    receiptHash: '6'.repeat(64),
  }));
  const [first, second] = [identity.uid, secondUid].sort();
  const failing = d1For(recovery.sqlite, { beforeWrite(sql, args) {
    if (sql.includes('INSERT INTO recovery_account_erasure_denials') && args[0] === first) {
      throw new Error('synthetic denial failure');
    }
  } });
  assert.deepEqual(await runOneKindeAccountErasureStep(db, failing), {
    nextCursor: first, result: { outcome: 'blocked' },
  });
  assert.deepEqual(await runOneKindeAccountErasureStep(db, failing, first), {
    nextCursor: second, result: { outcome: 'accepted' },
  });
  const status = sqlite.prepare('SELECT status FROM auth_principals WHERE uid=?');
  assert.equal(status.get(first).status, 'active');
  assert.equal(status.get(second).status, 'disabled');
  assert.deepEqual(await runOneKindeAccountErasureStep(db, failing, second), {
    nextCursor: null, result: { outcome: 'idle' },
  });
  assert.deepEqual(await runOneKindeAccountErasureStep(db, recovery.db), {
    nextCursor: first, result: { outcome: 'accepted' },
  });
  assert.equal(status.get(first).status, 'disabled');
});

void test('a recovery generation change during an owner failure stops the sweep without a cursor or retry ACK', async (t) => {
  const { db, sqlite, attempt, identity, write } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  const advance = controlSchedulerClock(t, sqlite);
  await write(db, identity);
  assert.ok(await recordKindeAccountErasureIntent(db, deletionRequestProof(attempt)));
  await assert.rejects(runKindeAccountErasureSweepTick(db, recovery.db),
    /kinde-erasure-scheduler-unavailable/);
  assert.equal(sqlite.prepare('SELECT lease_epoch FROM kinde_account_erasure_scheduler').get().lease_epoch, 0);
  const interrupted = d1For(recovery.sqlite, { beforeWrite(sql) {
    if (sql.includes('INSERT INTO recovery_account_erasure_denials')) {
      recovery.sqlite.exec("UPDATE recovery_control SET mode='sealed', generation=3");
      recovery.sqlite.exec("UPDATE recovery_control SET mode='open', generation=4");
      throw new Error('synthetic recovery swap');
    }
  } });
  await assert.rejects(runKindeAccountErasureSweepTick(db, interrupted, 2), /independent-recovery-fence-unavailable/);
  assert.equal(sqlite.prepare('SELECT cursor_uid FROM kinde_account_erasure_scheduler').get().cursor_uid, null);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_retries').get().n, 0);
  assert.equal(sqlite.prepare('SELECT status FROM auth_principals WHERE uid=?').get(identity.uid).status, 'active');
  assert.equal(recovery.sqlite.prepare('SELECT COUNT(*) AS n FROM recovery_account_erasure_denials').get().n, 0);
  advance(60_000);
  await assert.rejects(runKindeAccountErasureSweepTick(db, recovery.db, 2), /independent-recovery-fence-unavailable/);
  assert.deepEqual(await runKindeAccountErasureSweepTick(db, recovery.db, 4), {
    outcome: 'checkpointed', result: { outcome: 'accepted' },
  });
});

void test('a global recovery change during Management GET never grants a sweep checkpoint or DELETE', async (t) => {
  const { db, sqlite, attempt, identity, write, codec } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  await write(db, identity);
  const intent = await recordKindeAccountErasureIntent(db, deletionRequestProof(attempt));
  assert.equal(await acceptKindeAccountErasure(db, recovery.db, intent), true);
  assert.deepEqual(await runKindeAccountErasureAppStep(db, recovery.db, intent), { outcome: 'progress', removed: 2 });
  const calls = [];
  const dependencies = {
    issuer, codec, accessToken: 'synthetic.worker.token',
    async fetchImpl(request) {
      calls.push(request.method);
      recovery.sqlite.exec("UPDATE recovery_control SET mode='sealed', generation=3");
      recovery.sqlite.exec("UPDATE recovery_control SET mode='open', generation=4");
      return Response.json({ code: 'OK', message: 'Synthetic lookup', users: [{ id: subject }] });
    },
  };
  await assert.rejects(runKindeAccountErasureSweepTick(db, recovery.db, 2, dependencies),
    /independent-recovery-fence-unavailable/);
  assert.deepEqual(calls, ['GET']);
  assert.equal(sqlite.prepare('SELECT cursor_uid FROM kinde_account_erasure_scheduler').get().cursor_uid, null);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_retries').get().n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_completions').get().n, 0);
});

void test('a generation change after the cursor write withholds the sweep success response', async (t) => {
  const { db, sqlite, attempt, identity, write } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  await write(db, identity);
  assert.ok(await recordKindeAccountErasureIntent(db, deletionRequestProof(attempt)));
  const intercepted = d1For(sqlite, { afterWrite(sql) {
    if (sql.includes('SET cursor_uid = ?')) {
      recovery.sqlite.exec("UPDATE recovery_control SET mode='sealed', generation=3");
      recovery.sqlite.exec("UPDATE recovery_control SET mode='open', generation=4");
    }
  } });
  await assert.rejects(runKindeAccountErasureSweepTick(intercepted, recovery.db, 2),
    /independent-recovery-fence-unavailable/);
  assert.equal(sqlite.prepare('SELECT cursor_uid FROM kinde_account_erasure_scheduler').get().cursor_uid, identity.uid);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_completions').get().n, 0);
});

void test('the scheduled sweep uses D1 time for bounded per-owner retry and resets only after real progress', async (t) => {
  const { db, sqlite, attempt, identity, write } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  const advance = controlSchedulerClock(t, sqlite);
  await write(db, identity);
  assert.ok(await recordKindeAccountErasureIntent(db, deletionRequestProof(attempt)));
  let denyAvailable = false;
  const flaky = d1For(recovery.sqlite, { beforeWrite(sql) {
    if (!denyAvailable && sql.includes('INSERT INTO recovery_account_erasure_denials')) {
      throw new Error('synthetic denial outage');
    }
  } });
  const retry = sqlite.prepare('SELECT failure_count, retry_after_ms FROM kinde_account_erasure_retries WHERE uid=?');
  const tick = () => runKindeAccountErasureSweepTick(db, flaky, 2);

  assert.deepEqual(await tick(), { outcome: 'checkpointed', result: { outcome: 'blocked' } });
  const first = retry.get(identity.uid);
  assert.equal(first.failure_count, 1);
  assert.deepEqual(await tick(), { outcome: 'checkpointed', result: { outcome: 'idle' } });
  assert.deepEqual(await tick(), { outcome: 'checkpointed', result: { outcome: 'deferred' } });
  assert.equal(retry.get(identity.uid).failure_count, 1);
  assert.equal(sqlite.prepare('SELECT status FROM auth_principals WHERE uid=?').get(identity.uid).status, 'active');

  advance(60_000);
  assert.deepEqual(await tick(), { outcome: 'checkpointed', result: { outcome: 'idle' } });
  assert.deepEqual(await tick(), { outcome: 'checkpointed', result: { outcome: 'blocked' } });
  const second = retry.get(identity.uid);
  assert.equal(second.failure_count, 2);
  assert.equal(second.retry_after_ms - first.retry_after_ms, 120_000);
  assert.deepEqual(await tick(), { outcome: 'checkpointed', result: { outcome: 'idle' } });
  advance(119_999);
  assert.deepEqual(await tick(), { outcome: 'checkpointed', result: { outcome: 'deferred' } });
  denyAvailable = true;
  assert.deepEqual(await tick(), { outcome: 'checkpointed', result: { outcome: 'idle' } });
  advance(1);
  assert.deepEqual(await tick(), { outcome: 'checkpointed', result: { outcome: 'accepted' } });
  assert.equal(retry.get(identity.uid), undefined);
  assert.equal(sqlite.prepare('SELECT status FROM auth_principals WHERE uid=?').get(identity.uid).status, 'disabled');
});

void test('a lost retry write reply or expired sweep lease never checkpoints a blocked owner', async (t) => {
  const { db, sqlite, attempt, identity, write } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  const advance = controlSchedulerClock(t, sqlite);
  await write(db, identity);
  assert.ok(await recordKindeAccountErasureIntent(db, deletionRequestProof(attempt)));
  const failing = d1For(recovery.sqlite, { beforeWrite(sql) {
    if (sql.includes('INSERT INTO recovery_account_erasure_denials')) throw new Error('synthetic denial outage');
  } });
  const lost = d1For(sqlite, { afterFirst(sql) {
    if (sql.includes('INSERT INTO kinde_account_erasure_retries')) throw new Error('synthetic retry ACK lost');
  } });
  const checkpoint = sqlite.prepare('SELECT cursor_uid, lease_until_ms FROM kinde_account_erasure_scheduler');
  await assert.rejects(runKindeAccountErasureSweepTick(lost, failing, 2), /synthetic retry ACK lost/);
  assert.equal(checkpoint.get().cursor_uid, null);
  assert.equal(sqlite.prepare('SELECT failure_count FROM kinde_account_erasure_retries').get().failure_count, 1);
  assert.deepEqual(await runKindeAccountErasureSweepTick(db, recovery.db, 2), { outcome: 'not-claimed' });
  advance(60_000);
  assert.deepEqual(await runKindeAccountErasureSweepTick(db, recovery.db, 2), {
    outcome: 'checkpointed', result: { outcome: 'accepted' },
  });
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_retries').get().n, 0);
  assert.equal(checkpoint.get().lease_until_ms, 0);
});

void test('repeated denial outages cap the retry interval at one hour without changing account access', async (t) => {
  const { db, sqlite, attempt, identity, write } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  const advance = controlSchedulerClock(t, sqlite);
  await write(db, identity);
  assert.ok(await recordKindeAccountErasureIntent(db, deletionRequestProof(attempt)));
  const failing = d1For(recovery.sqlite, { beforeWrite(sql) {
    if (sql.includes('INSERT INTO recovery_account_erasure_denials')) throw new Error('synthetic outage');
  } });
  const retry = sqlite.prepare('SELECT failure_count, retry_after_ms FROM kinde_account_erasure_retries WHERE uid=?');
  let now = Date.now();
  for (let attemptNumber = 1; attemptNumber <= 9; attemptNumber += 1) {
    assert.deepEqual(await runKindeAccountErasureSweepTick(db, failing, 2), {
      outcome: 'checkpointed', result: { outcome: 'blocked' },
    });
    const row = retry.get(identity.uid);
    const interval = attemptNumber >= 7 ? 3_600_000 : 60_000 * 2 ** (attemptNumber - 1);
    assert.equal(row.failure_count, Math.min(7, attemptNumber));
    assert.ok(Math.abs(row.retry_after_ms - now - interval) < 1000);
    assert.deepEqual(await runKindeAccountErasureSweepTick(db, failing, 2), {
      outcome: 'checkpointed', result: { outcome: 'idle' },
    });
    advance(interval);
    now += interval;
  }
  assert.equal(sqlite.prepare('SELECT status FROM auth_principals WHERE uid=?').get(identity.uid).status, 'active');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_requests').get().n, 0);
});

void test('an expired scheduler lease cannot create a retry record or skip an owner', async (t) => {
  const { db, sqlite, attempt, identity, write } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  const advance = controlSchedulerClock(t, sqlite);
  await write(db, identity);
  assert.ok(await recordKindeAccountErasureIntent(db, deletionRequestProof(attempt)));
  const slowFailure = d1For(recovery.sqlite, { beforeWrite(sql) {
    if (sql.includes('INSERT INTO recovery_account_erasure_denials')) {
      advance(60_000);
      throw new Error('synthetic slow outage');
    }
  } });
  await assert.rejects(runKindeAccountErasureSweepTick(db, slowFailure, 2), /kinde-erasure-retry-unavailable/);
  assert.equal(sqlite.prepare('SELECT cursor_uid FROM kinde_account_erasure_scheduler').get().cursor_uid, null);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_retries').get().n, 0);
  assert.deepEqual(await runKindeAccountErasureSweepTick(db, recovery.db, 2), {
    outcome: 'checkpointed', result: { outcome: 'accepted' },
  });
});

void test('a lost retry-clear reply preserves the cursor and safely replays an accepted request', async (t) => {
  const { db, sqlite, attempt, identity, write } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  const advance = controlSchedulerClock(t, sqlite);
  await write(db, identity);
  assert.ok(await recordKindeAccountErasureIntent(db, deletionRequestProof(attempt)));
  sqlite.prepare('INSERT INTO kinde_account_erasure_retries VALUES (?, 1, 1)').run(identity.uid);
  const lost = d1For(sqlite, { afterWrite(sql) {
    if (sql.includes('DELETE FROM kinde_account_erasure_retries')) throw new Error('synthetic retry clear ACK lost');
  } });
  await assert.rejects(runKindeAccountErasureSweepTick(lost, recovery.db, 2), /synthetic retry clear ACK lost/);
  assert.equal(sqlite.prepare('SELECT cursor_uid FROM kinde_account_erasure_scheduler').get().cursor_uid, null);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_retries').get().n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_requests').get().n, 1);
  advance(60_000);
  assert.deepEqual(await runKindeAccountErasureSweepTick(db, recovery.db, 2), {
    outcome: 'checkpointed', result: { outcome: 'progress', removed: 2 },
  });
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_requests').get().n, 1);
});

void test('sweep commits a durable cursor even after its write reply is lost, then starts a new sweep', async (t) => {
  const { db, sqlite, attempt, identity, write } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  await write(db, identity);
  assert.ok(await recordKindeAccountErasureIntent(db, deletionRequestProof(attempt)));
  const lostReply = d1For(sqlite, { afterWrite(sql) {
    if (sql.includes('SET cursor_uid = ?')) throw new Error('synthetic checkpoint ACK lost');
  } });
  const checkpoint = sqlite.prepare('SELECT cursor_uid, lease_epoch, lease_until_ms FROM kinde_account_erasure_scheduler');
  assert.deepEqual(await runKindeAccountErasureSweepTick(lostReply, recovery.db, 2), {
    outcome: 'checkpointed', result: { outcome: 'accepted' },
  });
  assert.deepEqual({ ...checkpoint.get() }, { cursor_uid: identity.uid, lease_epoch: 1, lease_until_ms: 0 });
  assert.deepEqual(await runKindeAccountErasureSweepTick(d1For(sqlite), recovery.db, 2), {
    outcome: 'checkpointed', result: { outcome: 'idle' },
  });
  assert.deepEqual({ ...checkpoint.get() }, { cursor_uid: null, lease_epoch: 2, lease_until_ms: 0 });
  assert.deepEqual(await runKindeAccountErasureSweepTick(db, recovery.db, 2), {
    outcome: 'checkpointed', result: { outcome: 'progress', removed: 2 },
  });
  assert.throws(() => sqlite.exec('DELETE FROM kinde_account_erasure_scheduler'), /scheduler-immutable/);
  assert.throws(() => sqlite.exec("UPDATE kinde_account_erasure_scheduler SET cursor_uid=NULL"), /scheduler-fenced/);
});

void test('scheduled account application mode resumes durable intents without Management', async (t) => {
  const { db, sqlite, attempt, identity, write } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  await write(db, identity);
  assert.ok(await recordKindeAccountErasureIntent(db, deletionRequestProof(attempt)));
  const env = {
    CF06_ERASURE_RUN_ENABLED: 'enabled', CF06_RECOVERY_GENERATION: '2',
    CF06_ERASURE_RUN_MODE: 'account-application',
    DB: db,
    RECOVERY_DB: recovery.db,
  };
  const checkpoint = sqlite.prepare('SELECT cursor_uid, lease_epoch, lease_until_ms FROM kinde_account_erasure_scheduler');
  assert.deepEqual(await healthErasureWorker.scheduled({}, { ...env, CF06_ERASURE_RUN_ENABLED: 'disabled' }),
    { outcome: 'paused' });
  assert.deepEqual(await healthErasureWorker.scheduled({}, { ...env, CF06_RECOVERY_GENERATION: undefined }),
    { outcome: 'paused' });
  await assert.rejects(healthErasureWorker.scheduled({}, { ...env, CF06_RECOVERY_GENERATION: '1',
    get DB() { throw new Error('primary-was-read'); } }), /independent-recovery-fence-unavailable/);
  assert.deepEqual({ ...checkpoint.get() }, { cursor_uid: null, lease_epoch: 0, lease_until_ms: 0 });
  assert.deepEqual(await healthErasureWorker.scheduled({}, env), {
    outcome: 'checkpointed', result: { outcome: 'accepted' },
  });
  assert.deepEqual({ ...checkpoint.get() }, { cursor_uid: identity.uid, lease_epoch: 1, lease_until_ms: 0 });
  assert.equal(sqlite.prepare('SELECT status FROM auth_principals WHERE uid=?').get(identity.uid).status, 'disabled');
  await assert.rejects(requireIndependentAccountAccess(recovery.db, identity.uid), /independent-recovery-fence-unavailable/);
  assert.deepEqual(await healthErasureWorker.scheduled({}, env), {
    outcome: 'checkpointed', result: { outcome: 'idle' },
  });
  assert.deepEqual(await healthErasureWorker.scheduled({}, env), {
    outcome: 'checkpointed', result: { outcome: 'progress', removed: 2 },
  });
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_completions').get().n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_erasure_targets').get().n, 1);
  await assert.rejects(healthErasureWorker.scheduled({}, { ...env, RECOVERY_DB: db }),
    /independent-recovery-fence-unavailable/);
});

void test('alternating scheduled mode persists one lane per tick and survives lost assignment or a blocked health lane', async (t) => {
  const { db, sqlite, attempt, identity, write } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  await write(db, identity);
  assert.ok(await recordKindeAccountErasureIntent(db, deletionRequestProof(attempt)));
  const env = {
    CF06_ERASURE_RUN_ENABLED: 'enabled', CF06_RECOVERY_GENERATION: '2',
    CF06_ERASURE_RUN_MODE: 'alternating-application',
    DB: db, RECOVERY_DB: recovery.db,
  };
  const turn = sqlite.prepare('SELECT turn FROM erasure_dispatch_control WHERE singleton=1');
  const requests = sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_requests');
  assert.equal(turn.get().turn, 0);
  assert.deepEqual(await healthErasureWorker.scheduled({}, { ...env, CF06_ERASURE_RUN_ENABLED: 'disabled' }), { outcome: 'paused' });
  await assert.rejects(healthErasureWorker.scheduled({}, { ...env, CF06_RECOVERY_GENERATION: '1' }),
    /independent-recovery-fence-unavailable/);
  assert.equal(turn.get().turn, 0);
  await assert.rejects(healthErasureWorker.scheduled({}, { ...env, RECOVERY_DB: db }), /independent-recovery-fence-unavailable/);
  assert.equal(turn.get().turn, 0);
  const lost = d1For(sqlite, { afterFirst(sql) {
    if (sql.includes('UPDATE erasure_dispatch_control')) throw new Error('lost-dispatch-reply');
  } });
  await assert.rejects(healthErasureWorker.scheduled({}, { ...env, DB: lost }), /lost-dispatch-reply/);
  assert.equal(turn.get().turn, 1);
  assert.equal(requests.get().n, 0);
  assert.deepEqual(await healthErasureWorker.scheduled({}, env), {
    outcome: 'checkpointed', result: { outcome: 'accepted' },
  });
  assert.equal(requests.get().n, 1);
  assert.equal(turn.get().turn, 2);

  // A failed health turn must not prevent the subsequent account turn.
  let recoverySessions = 0;
  const failingRecovery = { withSession(mode) {
    if (++recoverySessions > 1) throw new Error('synthetic-recovery-failure');
    return recovery.db.withSession(mode);
  } };
  await assert.rejects(healthErasureWorker.scheduled({}, { ...env, RECOVERY_DB: failingRecovery }), /synthetic-recovery-failure/);
  assert.equal(turn.get().turn, 3);
  assert.deepEqual(await healthErasureWorker.scheduled({}, env), {
    outcome: 'checkpointed', result: { outcome: 'idle' },
  });
  const simultaneous = await Promise.all([
    healthErasureWorker.scheduled({}, env), healthErasureWorker.scheduled({}, env),
  ]);
  assert.deepEqual(simultaneous, [
    { outcome: 'idle' }, { outcome: 'checkpointed', result: { outcome: 'progress', removed: 2 } },
  ]);
  assert.equal(turn.get().turn, 6);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_completions').get().n, 0);
  assert.throws(() => sqlite.exec('UPDATE erasure_dispatch_control SET turn=0'), /dispatch-fenced/);
  assert.throws(() => sqlite.exec('DELETE FROM erasure_dispatch_control'), /dispatch-immutable/);
  assert.throws(() => sqlite.exec('INSERT OR REPLACE INTO erasure_dispatch_control VALUES (1, 0)'), /dispatch-immutable/);
});

function controlSchedulerClock(t, sqlite) {
  const clock = new DatabaseSync(':memory:');
  t.after(() => clock.close());
  let now = Date.now();
  const format = clock.prepare('SELECT strftime(?, ?) AS value');
  sqlite.function('strftime', (pattern, date) =>
    format.get(pattern, date === 'now' ? new Date(now).toISOString() : date).value);
  return ms => { now += ms; };
}

void test('a lost claim cannot run an owner step and its expired lease restarts from the same cursor', async (t) => {
  const { db, sqlite, attempt, identity, write } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  const advance = controlSchedulerClock(t, sqlite);
  await write(db, identity);
  assert.ok(await recordKindeAccountErasureIntent(db, deletionRequestProof(attempt)));
  const lostClaim = d1For(sqlite, { afterFirst(sql) {
    if (sql.includes('UPDATE kinde_account_erasure_scheduler')) throw new Error('synthetic claim ACK lost');
  } });
  await assert.rejects(runKindeAccountErasureSweepTick(lostClaim, recovery.db, 2), /synthetic claim ACK lost/);
  assert.deepEqual(await runKindeAccountErasureSweepTick(db, recovery.db, 2), { outcome: 'not-claimed' });
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_requests').get().n, 0);
  assert.equal(recovery.sqlite.prepare('SELECT COUNT(*) AS n FROM recovery_account_erasure_denials').get().n, 0);
  advance(60_000);
  assert.deepEqual(await runKindeAccountErasureSweepTick(db, recovery.db, 2), {
    outcome: 'checkpointed', result: { outcome: 'accepted' },
  });
  assert.deepEqual({ ...sqlite.prepare('SELECT cursor_uid, lease_epoch FROM kinde_account_erasure_scheduler').get() },
    { cursor_uid: identity.uid, lease_epoch: 2 });
});

void test('a sweep whose lease expires after an owner write cannot advance the cursor or undo the durable request', async (t) => {
  const { db, sqlite, attempt, identity, write } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  const advance = controlSchedulerClock(t, sqlite);
  await write(db, identity);
  assert.ok(await recordKindeAccountErasureIntent(db, deletionRequestProof(attempt)));
  const slow = d1For(recovery.sqlite, { afterWrite(sql) {
    if (sql.includes('INSERT INTO recovery_account_erasure_denials')) advance(60_000);
  } });
  assert.deepEqual(await runKindeAccountErasureSweepTick(db, slow, 2), { outcome: 'contended' });
  assert.equal(sqlite.prepare('SELECT cursor_uid FROM kinde_account_erasure_scheduler').get().cursor_uid, null);
  assert.equal(sqlite.prepare('SELECT status FROM auth_principals WHERE uid=?').get(identity.uid).status, 'disabled');
  await assert.rejects(requireIndependentAccountAccess(recovery.db, identity.uid), /independent-recovery-fence-unavailable/);
  const results = await Promise.all([
    runKindeAccountErasureSweepTick(db, recovery.db, 2),
    runKindeAccountErasureSweepTick(db, recovery.db, 2),
  ]);
  assert.deepEqual(results.map(x => x.outcome).sort(), ['checkpointed', 'not-claimed']);
  assert.equal(sqlite.prepare('SELECT cursor_uid FROM kinde_account_erasure_scheduler').get().cursor_uid, identity.uid);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_requests').get().n, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_completions').get().n, 0);
});
