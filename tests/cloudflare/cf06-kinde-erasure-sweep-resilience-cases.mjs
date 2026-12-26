import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { deriveKindeOwnerId } from '../../cloudflare/auth/kinde-owner-id.mjs';
import { runKindeAccountErasureAppStep } from '../../cloudflare/jobs/kinde-account-erasure-app-step.mjs';
import { runOneKindeAccountErasureStep } from '../../cloudflare/jobs/kinde-account-erasure-runner.mjs';
import { runKindeAccountErasureSweepTick } from '../../cloudflare/jobs/kinde-account-erasure-scheduler.mjs';
import { acceptKindeAccountErasure, recordKindeAccountErasureIntent } from '../../cloudflare/jobs/kinde-account-erasure-requests.mjs';
import { requireIndependentAccountAccess } from '../../cloudflare/recovery/account-erasure-denials.mjs';
import { issuer, subject, d1For, deletionAttemptFixture, deletionRequestProof, openRecoveryFixture, controlSchedulerClock } from './cf06-kinde-erasure-fixture.mjs';

const HISTORICAL_UID = index => 'k_' + '-'.repeat(39) + String(index).padStart(4, '0');

/** Owners that only a past or damaged database could hold: the real fences
 * refuse them, so they are written with the triggers of the table removed. */
function insertHistoricalIntents(sqlite, count, { eligibleAtMs, completed }) {
  const triggers = sqlite.prepare(`SELECT name, sql FROM sqlite_schema WHERE type = 'trigger'
    AND tbl_name IN ('kinde_account_erasure_intents', 'kinde_account_erasure_completions')`).all();
  for (const { name } of triggers) sqlite.exec('DROP TRIGGER ' + name);
  sqlite.exec('PRAGMA foreign_keys = OFF');
  const recordedAtMs = Date.UTC(2020, 0, 1);
  for (let index = 0; index < count; index += 1) {
    const uid = HISTORICAL_UID(index);
    sqlite.prepare(`INSERT INTO kinde_account_erasure_intents (uid, auth_epoch, receipt_hash, confirmed_at_ms,
      inactivity_generation, inactivity_recorded_at_ms, inactivity_eligible_at_ms) VALUES (?, 1, ?, ?, 1, ?, ?)`)
      .run(uid, index.toString(16).padStart(64, '0'), eligibleAtMs, recordedAtMs, eligibleAtMs);
    if (completed) {
      sqlite.prepare('INSERT INTO kinde_account_erasure_completions VALUES (?, 1, 1, ?)').run(uid, 'a'.repeat(64));
    }
  }
  for (const { sql } of triggers) sqlite.exec(sql);
  sqlite.exec('PRAGMA foreign_keys = ON');
}

export function registerSweepResilienceTests() {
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

  void test('an unreadable intent fails its invocation visibly but never stops the following owner', async (t) => {
    const { db, sqlite, attempt, identity, write } = await deletionAttemptFixture(t);
    const recovery = openRecoveryFixture(t);
    await write(db, identity);
    assert.ok(await recordKindeAccountErasureIntent(db, deletionRequestProof(attempt)));
    // Allowed by the SQL CHECK, but not the date computed from the evidence.
    insertHistoricalIntents(sqlite, 1, { eligibleAtMs: Date.UTC(2024, 0, 1), completed: false });
    await assert.rejects(runKindeAccountErasureSweepTick(db, recovery.db, 2), /kinde-erasure-operator-required/);
    assert.equal(sqlite.prepare('SELECT cursor_uid FROM kinde_account_erasure_scheduler').get().cursor_uid, HISTORICAL_UID(0));
    assert.deepEqual(await runKindeAccountErasureSweepTick(db, recovery.db, 2), {
      outcome: 'checkpointed', result: { outcome: 'accepted' },
    });
    assert.equal(sqlite.prepare('SELECT failure_count FROM kinde_account_erasure_retries WHERE uid=?')
      .get(HISTORICAL_UID(0)).failure_count, 1);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_requests').get().n, 1);
    assert.equal(recovery.sqlite.prepare('SELECT COUNT(*) AS n FROM recovery_account_erasure_denials').get().n, 1);
  });

  void test('a long terminal history delays a new erasure by a few bounded ticks only', async (t) => {
    const { db, sqlite, attempt, identity, write } = await deletionAttemptFixture(t);
    const recovery = openRecoveryFixture(t);
    await write(db, identity);
    assert.ok(await recordKindeAccountErasureIntent(db, deletionRequestProof(attempt)));
    insertHistoricalIntents(sqlite, 120, { eligibleAtMs: Date.UTC(2024, 0, 1), completed: true });
    const outcomes = [];
    for (let tick = 0; tick < 3; tick += 1) {
      outcomes.push((await runKindeAccountErasureSweepTick(db, recovery.db, 2)).result.outcome);
    }
    assert.deepEqual(outcomes, ['already-recorded', 'already-recorded', 'accepted']);
    assert.equal(sqlite.prepare('SELECT status FROM auth_principals WHERE uid=?').get(identity.uid).status, 'disabled');
  });

  void test('an unproven provider absence is looked up rarely and becomes a visible failure for the operator', async (t) => {
    const { db, sqlite, attempt, identity, write, codec } = await deletionAttemptFixture(t);
    const recovery = openRecoveryFixture(t);
    const advance = controlSchedulerClock(t, sqlite);
    await write(db, identity);
    const intent = await recordKindeAccountErasureIntent(db, deletionRequestProof(attempt));
    assert.equal(await acceptKindeAccountErasure(db, recovery.db, intent), true);
    let present = true;
    let tokens = 0;
    const dependencies = {
      issuer, codec, async accessToken() { tokens += 1; return 'synthetic.worker.token'; },
      async fetchImpl(request) {
        if (request.method === 'DELETE') {
          present = false;
          throw new Error('synthetic DELETE reply lost');
        }
        return Response.json({ code: 'OK', message: 'Synthetic lookup', users: present ? [{ id: subject }] : [] });
      },
    };
    const tick = () => runKindeAccountErasureSweepTick(db, recovery.db, 2, dependencies);
    const retry = sqlite.prepare('SELECT failure_count, retry_after_ms FROM kinde_account_erasure_retries WHERE uid=?');
    assert.equal((await tick()).result.outcome, 'progress');
    assert.equal((await tick()).result.outcome, 'idle');
    assert.equal((await tick()).result.outcome, 'provider-unconfirmed');
    for (let failures = 2; failures <= 6; failures += 1) {
      advance(3_600_000);
      assert.equal((await tick()).result.outcome, 'idle');
      assert.equal((await tick()).result.outcome, 'provider-reconciliation-required');
      assert.equal(retry.get(identity.uid).failure_count, failures);
    }
    advance(3_600_000);
    assert.equal((await tick()).result.outcome, 'idle');
    await assert.rejects(tick(), /kinde-erasure-operator-required/);
    const minted = tokens;
    assert.equal((await tick()).result.outcome, 'idle');
    advance(21_599_000);
    assert.equal((await tick()).result.outcome, 'deferred');
    assert.equal(tokens, minted, 'a deferred owner mints no Management token');
    assert.equal((await tick()).result.outcome, 'idle');
    advance(1000);
    await assert.rejects(tick(), /kinde-erasure-operator-required/);
    assert.equal(tokens, minted + 1);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_completions').get().n, 0);
  });
}

export function registerSweepLeaseTests() {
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
}
