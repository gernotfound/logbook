import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { generateKeyPair, SignJWT } from 'jose';
import frontend from '../../cloudflare/auth-proxy.mjs';
import { createKindeHttpHandler } from '../../cloudflare/auth/kinde-http-worker.mjs';
import { readKindeDeletionStatus } from '../../cloudflare/auth/kinde-deletion-status.mjs';
import { deriveKindeOwnerId } from '../../cloudflare/auth/kinde-owner-id.mjs';
import { releaseCloudAccountDataKey } from '../../cloudflare/api/cloud-key-store.mjs';
import { finishOnlineConversion } from '../../cloudflare/api/online-conversion-store.mjs';
import { onlineBatchHash } from '../../cloudflare/api/online-session-contract.mjs';
import { commitOnlineSessionBatch, writeOnlineBulk } from '../../cloudflare/api/online-session-store.mjs';
import healthErasureWorker from '../../cloudflare/jobs/health-erasure-worker.mjs';
import { runKindeAccountErasureAppStep } from '../../cloudflare/jobs/kinde-account-erasure-app-step.mjs';
import { runKindeAccountErasureProviderStep } from '../../cloudflare/jobs/kinde-account-erasure-provider-step.mjs';
import { runOneKindeAccountErasureStep } from '../../cloudflare/jobs/kinde-account-erasure-runner.mjs';
import { runKindeAccountErasureSweepTick } from '../../cloudflare/jobs/kinde-account-erasure-scheduler.mjs';
import { acceptKindeAccountErasure, recordKindeAccountErasureIntent } from '../../cloudflare/jobs/kinde-account-erasure-requests.mjs';
import { createKindeErasureManagement } from '../../cloudflare/jobs/kinde-erasure-management.mjs';
import { requireIndependentAccountAccess } from '../../cloudflare/recovery/account-erasure-denials.mjs';
import { D1_NOW_MS } from '../../cloudflare/sql/d1-time.mjs';
import { D1 } from './cloud-key-http-fixture.mjs';
import { issuer, subject, d1For, deletionAttemptFixture, deletionRequestProof, openRecoveryFixture } from './cf06-kinde-erasure-fixture.mjs';

void test('terminal SQL rejects one remaining owner residue at a time before committing the final receipt', async (t) => {
  const { db, sqlite, attempt, identity, write } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  const { uid } = identity;
  await write(db, identity);
  sqlite.prepare(`INSERT INTO kinde_account_activity
    (uid, first_observed_at_ms, last_recorded_at_ms) VALUES (?, ${D1_NOW_MS}, ${D1_NOW_MS})`).run(uid);
  const intent = await recordKindeAccountErasureIntent(db, deletionRequestProof(attempt));
  assert.equal(await acceptKindeAccountErasure(db, recovery.db, intent), true);

  const leaseToken = '4'.repeat(64);
  const nowMs = sqlite.prepare(`SELECT ${D1_NOW_MS} AS now_ms`).get().now_ms;
  const acknowledgedAtMs = nowMs - 1000;
  sqlite.prepare('INSERT INTO kinde_account_erasure_provider_progress (uid) VALUES (?)').run(uid);
  sqlite.prepare(`UPDATE kinde_account_erasure_provider_progress
    SET lease_epoch = 1, lease_token = ?, lease_until_ms = ?,
      present_at_ms = ?, delete_started_at_ms = ?, delete_acknowledged_at_ms = ?
    WHERE uid = ?`).run(leaseToken, nowMs + 60_000,
    acknowledgedAtMs, acknowledgedAtMs, acknowledgedAtMs, uid);
  // This is a deliberately synthetic SQL ACK: the test verifies the database
  // terminal transaction independently, not evidence from the Kinde provider.
  const complete = sqlite.prepare(`INSERT INTO kinde_account_erasure_completions
    (uid, completed_at_ms, lease_epoch, lease_token)
    VALUES (?, ${D1_NOW_MS}, 1, ?)`);
  const count = table => sqlite.prepare('SELECT COUNT(*) AS n FROM ' + table + ' WHERE uid = ?').get(uid).n;
  const assertBlocked = label => {
    assert.throws(() => complete.run(uid, leaseToken),
      /kinde-account-erasure-completion-fenced/, label);
    assert.equal(count('kinde_account_erasure_completions'), 0, label + ': no terminal proof');
    assert.equal(sqlite.prepare('SELECT status FROM auth_principals WHERE uid = ?').get(uid).status,
      'disabled', label + ': principal stays disabled');
    assert.equal(count('kinde_erasure_targets'), 1, label + ': encrypted target remains recoverable');
  };

  sqlite.prepare('DELETE FROM auth_sessions WHERE uid = ?').run(uid);
  assert.equal(count('kinde_account_activity'), 1);
  assertBlocked('foreground activity remains');
  sqlite.prepare('DELETE FROM kinde_account_activity WHERE uid = ?').run(uid);

  sqlite.prepare(`INSERT INTO kinde_deletion_oauth_attempts
    (state_hash, browser_hash, session_hash, uid, auth_epoch, code_verifier, nonce,
      issued_at_ms, expires_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run('5'.repeat(64), attempt.browserHash, attempt.sessionHash,
      uid, attempt.authEpoch, attempt.verifier, attempt.nonce, nowMs, nowMs + 300_000);
  assert.equal(count('kinde_deletion_oauth_attempts'), 1);
  assertBlocked('deletion reauthentication state remains');
  sqlite.prepare('DELETE FROM kinde_deletion_oauth_attempts WHERE uid = ?').run(uid);

  sqlite.prepare(`INSERT INTO auth_sessions
    (token_hash, uid, auth_epoch, csrf_hash, issued_at_ms,
      idle_expires_at_ms, absolute_expires_at_ms)
    VALUES (?, ?, 2, ?, ?, ?, ?)`)
    .run('6'.repeat(64), uid, '7'.repeat(64), nowMs,
      nowMs + 60_000, nowMs + 120_000);
  assert.equal(count('auth_sessions'), 1);
  assertBlocked('session row remains after owner epoch revocation');
  sqlite.prepare('DELETE FROM auth_sessions WHERE uid = ?').run(uid);

  sqlite.prepare("INSERT INTO sync_subjects (uid, status, consent_revision, fence_epoch) VALUES (?, 'active', 1, 1)")
    .run(uid);
  assertBlocked('health owner remains without a terminal erasure proof');
  sqlite.prepare('DELETE FROM sync_subjects WHERE uid = ?').run(uid);

  assert.equal(count('kinde_account_erasure_completions'), 0);
  assert.equal(complete.run(uid, leaseToken).changes, 1);
  assert.equal(count('kinde_account_erasure_completions'), 1);
  assert.equal(sqlite.prepare('SELECT status FROM auth_principals WHERE uid = ?').get(uid).status, 'deleted');
  assert.equal(count('kinde_erasure_targets'), 0);
  assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});

void test('the provider runs last and the final receipt survives a lost D1 reply after commit', async (t) => {
  const { db, sqlite, attempt, identity, write, codec } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  await write(db, identity);
  const intent = await recordKindeAccountErasureIntent(db, deletionRequestProof(attempt));
  assert.equal(await acceptKindeAccountErasure(db, recovery.db, intent), true);
  const calls = [];
  let tokenRequests = 0;
  let present = true;
  let expireOnRead = false;
  const dependencies = {
    issuer, codec, accessToken: async () => { tokenRequests += 1; return 'synthetic.worker.token'; },
    async fetchImpl(request) {
      calls.push(request.method);
      assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions WHERE uid=?').get(identity.uid).n, 0);
      assert.equal(sqlite.prepare('SELECT status FROM auth_principals WHERE uid=?').get(identity.uid).status, 'disabled');
      if (request.method === 'DELETE') {
        const url = new URL(request.url);
        assert.equal(url.searchParams.get('id'), subject);
        assert.equal(url.searchParams.get('is_delete_profile'), 'true');
        present = false;
        return Response.json({ code: 'OK', message: 'Synthetic deletion acknowledgement' });
      }
      if (expireOnRead) sqlite.exec('UPDATE kinde_account_erasure_provider_progress SET lease_until_ms=1');
      return Response.json({ code: 'OK', message: 'Synthetic lookup', users: present ? [{ id: subject }] : [] });
    },
  };
  assert.deepEqual(await runOneKindeAccountErasureStep(db, recovery.db, null, dependencies), {
    nextCursor: identity.uid, result: { outcome: 'progress', removed: 2 },
  });
  assert.deepEqual(calls, []);
  assert.equal(tokenRequests, 0);
  assert.deepEqual(await runKindeAccountErasureProviderStep(db, recovery.db, intent, dependencies), { outcome: 'provider-acknowledged' });
  assert.equal(tokenRequests, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_completions').get().n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_erasure_targets').get().n, 1);
  expireOnRead = true;
  assert.deepEqual(await runKindeAccountErasureProviderStep(db, recovery.db, intent, dependencies), { outcome: 'contended' });
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_completions').get().n, 0);
  const seedRetry = sqlite.prepare(`INSERT INTO kinde_account_erasure_retries
    (uid, failure_count, retry_after_ms) VALUES (?, 2, ?)`);
  seedRetry.run(identity.uid, Date.now() + 120_000);
  expireOnRead = false;
  const lostReply = d1For(sqlite, { afterWrite(sql) {
    if (sql.includes('INSERT INTO kinde_account_erasure_completions')) throw new Error('synthetic terminal reply lost');
  } });
  const completed = await runKindeAccountErasureProviderStep(lostReply, recovery.db, intent, dependencies);
  assert.equal(completed.outcome, 'complete');
  assert.ok(Number.isSafeInteger(completed.completedAtMs));
  assert.deepEqual(await runKindeAccountErasureProviderStep(db, recovery.db, intent, dependencies), completed);
  assert.deepEqual(await runOneKindeAccountErasureStep(db, recovery.db, null, dependencies), {
    nextCursor: identity.uid, result: { outcome: 'already-recorded' },
  });
  assert.deepEqual(calls, ['GET', 'DELETE', 'GET', 'GET']);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_completions').get().n, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_erasure_targets').get().n, 0);
  assert.equal(sqlite.prepare('SELECT status FROM auth_principals WHERE uid=?').get(identity.uid).status, 'deleted');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_retries').get().n, 0);
  assert.throws(() => seedRetry.run(identity.uid, Date.now() + 120_000), /kinde-erasure-retry-terminal/);
  await assert.rejects(requireIndependentAccountAccess(recovery.db, identity.uid), /independent-recovery-fence-unavailable/);
});

void test('full P4 account deletion drains committed and staged data before Kinde runs', async (t) => {
  const { db, sqlite, attempt, identity, write, codec } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  const { uid } = identity;
  const now = Date.now() - 1000;
  sqlite.prepare("INSERT INTO sync_subjects(uid,status,consent_revision,fence_epoch) VALUES (?,'active',1,1)").run(uid);
  sqlite.prepare('INSERT INTO sync_state(uid,revision) VALUES (?,0)').run(uid);
  sqlite.prepare("INSERT INTO health_consent_acceptances (uid,consent_revision,privacy_version,terms_version,accepted_at_ms,over_18_confirmed) VALUES (?,1,'privacy-v1','terms-v1',?,1)").run(uid, now);
  recovery.sqlite.prepare("INSERT INTO recovery_owner_fences VALUES (?, 'pending', 0, 1, 0, 1)").run(uid);
  recovery.sqlite.prepare("UPDATE recovery_owner_fences SET status='active', consent_revision=1, change_seq=2 WHERE uid=?").run(uid);
  const other = 'synthetic-unrelated-owner';
  sqlite.prepare("INSERT INTO auth_principals VALUES (?, 'active', ?, 1)").run(other, now);
  sqlite.prepare("INSERT INTO sync_subjects(uid,status,consent_revision,fence_epoch) VALUES (?,'active',1,1)").run(other);
  sqlite.prepare('INSERT INTO sync_state(uid,revision) VALUES (?,0)').run(other);

  const runtime = {
    DB: new D1(sqlite), RECOVERY_DB: recovery.db,
    CLOUD_ACCOUNT_KEK_V1: Buffer.alloc(32, 41).toString('base64'),
    CONSENT_PRIVACY_VERSION: 'privacy-v1', CONSENT_TERMS_VERSION: 'terms-v1',
    CF06_ERASURE_RUN_ENABLED: 'enabled', CF06_RECOVERY_GENERATION: '2',
  };
  const claims = { uid, authenticated: true, emailVerified: true, csrfVerified: true, rateGatePassed: true,
    sessionHash: attempt.sessionHash, fenceEpoch: 1, healthConsentRevision: 1 };
  const liveKey = await releaseCloudAccountDataKey(runtime.DB, runtime, claims, 'sync', 2);
  liveKey.fill(0);
  const scope = { sessionWitness: 'c'.repeat(64), expectedRecoveryGeneration: 2, expectedFenceEpoch: 1, consentRevision: 1 };
  const converted = await finishOnlineConversion(runtime, claims, {
    ...scope, expectedRevision: 0, conversionId: 'account-delete-conversion', documentCount: 0,
  });
  assert.equal(converted.committedRevision, 1);
  const document = revision => ({ _schemaVersion: 1, _sync: { protocolVersion: 4, revision, consentRevision: 1 },
    _sealed: { format: 'thelogbook-cloud-document', version: 2, nonce: 'A'.repeat(32), ciphertext: 'B'.repeat(48) } });
  const saved = await commitOnlineSessionBatch(runtime, claims, {
    ...scope, expectedRevision: 1, batchId: 'account-delete-committed',
    documents: [{ path: '', document: document(2) }],
  });
  assert.equal(saved.outcome, 'committed');
  const nextScope = { ...scope, expectedRevision: 2, batchId: 'account-delete-staged' };
  const pending = ['', ...Array.from({ length: 8 }, (_, i) => 'history_months/2026-0' + (i + 1))]
    .map(path => ({ path, document: document(3) }));
  const manifest = await Promise.all(pending.map(async row => ({ path: row.path, hash: await onlineBatchHash(row.document) })));
  const staged = await writeOnlineBulk(runtime, claims, {
    ...nextScope, phase: 'stage', start: true, documentCount: manifest.length, documents: pending.slice(0, 8),
    requestHash: await onlineBatchHash({ ...nextScope, phase: 'finish', manifest }),
  });
  assert.equal(staged.outcome, 'staged');

  const count = (table, owner = uid) => sqlite.prepare('SELECT COUNT(*) AS n FROM ' + table + ' WHERE uid=?').get(owner).n;
  const payloads = ['sync_documents', 'online_sync_receipts', 'online_conversion_receipts', 'online_bulk_documents', 'cloud_account_keys'];
  assert.deepEqual(payloads.map(table => count(table)), [1, 1, 1, 8, 1]);
  await write(db, identity);
  const intent = await recordKindeAccountErasureIntent(db, deletionRequestProof(attempt));
  assert.equal(await acceptKindeAccountErasure(db, recovery.db, intent), true);
  let providerCalls = 0;
  let present = true;
  const dependencies = { issuer, codec, accessToken: 'synthetic.worker.token',
    async fetchImpl(request) {
      providerCalls++;
      assert.deepEqual(payloads.map(table => count(table)), [0, 0, 0, 0, 0]);
      assert.deepEqual({ ...sqlite.prepare('SELECT status, consent_revision, erased_before_revision FROM sync_subjects WHERE uid=?').get(uid) },
        { status: 'withdrawn', consent_revision: 2, erased_before_revision: 2 });
      assert.equal(count('sync_subjects', other), 1);
      if (request.method === 'DELETE') {
        assert.equal(new URL(request.url).searchParams.get('id'), subject);
        present = false;
        return Response.json({ code: 'OK', message: 'Synthetic deletion acknowledgement' });
      }
      return Response.json({ code: 'OK', message: 'Synthetic lookup', users: present ? [{ id: subject }] : [] });
    },
  };
  assert.equal((await runKindeAccountErasureProviderStep(db, recovery.db, intent, dependencies)).outcome, 'progress');
  assert.equal((await runKindeAccountErasureProviderStep(db, recovery.db, intent, dependencies)).outcome, 'health-pending');
  assert.equal(providerCalls, 0);
  await assert.rejects(releaseCloudAccountDataKey(runtime.DB, runtime, claims, 'sync', 2), /cloud-account-key-unavailable/);
  let finalization;
  for (let i = 0; i < 24; i++) {
    finalization = await healthErasureWorker.scheduled(null, runtime);
    if (finalization.outcome === 'complete') break;
    assert.ok(['progress', 'awaiting-keys'].includes(finalization.outcome));
    sqlite.prepare('UPDATE health_erasure_jobs SET lease_until_ms=1 WHERE uid=?').run(uid);
  }
  assert.deepEqual(finalization, { outcome: 'complete', keyDisposition: 'destroyed' });
  assert.equal((await runKindeAccountErasureProviderStep(db, recovery.db, intent, dependencies)).outcome, 'provider-acknowledged');
  assert.equal((await runKindeAccountErasureProviderStep(db, recovery.db, intent, dependencies)).outcome, 'complete');
  assert.equal(providerCalls, 3);
  assert.equal(count('kinde_account_erasure_completions'), 1);
  assert.equal(count('sync_state', other), 1);
  await assert.rejects(requireIndependentAccountAccess(recovery.db, uid), /independent-recovery-fence-unavailable/);
  await assert.rejects(releaseCloudAccountDataKey(runtime.DB, runtime, claims, 'sync', 2), /cloud-account-key-unavailable/);
  assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});

void test('full account sweep with a terminal health proof leaves headroom within the Free D1 query budget', async (t) => {
  const { db, sqlite, attempt, identity, write, codec } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  await write(db, identity);
  const receiptToken = Buffer.alloc(32, 52).toString('base64url');
  const intent = await recordKindeAccountErasureIntent(db, {
    ...deletionRequestProof(attempt), receiptHash: createHash('sha256').update(receiptToken).digest('hex'),
  });
  sqlite.prepare("INSERT INTO sync_subjects(uid,status,consent_revision,fence_epoch) VALUES (?,'active',1,1)").run(identity.uid);
  sqlite.prepare('INSERT INTO sync_state(uid,revision) VALUES (?,0)').run(identity.uid);
  sqlite.prepare("INSERT INTO health_consent_acceptances (uid,consent_revision,privacy_version,terms_version,accepted_at_ms,over_18_confirmed) VALUES (?,1,'privacy-v1','terms-v1',?,1)").run(identity.uid, Date.now());
  recovery.sqlite.prepare("INSERT INTO recovery_owner_fences VALUES (?, 'pending', 0, 1, 0, 1)").run(identity.uid);
  recovery.sqlite.prepare("UPDATE recovery_owner_fences SET status='active', consent_revision=1, change_seq=2 WHERE uid=?").run(identity.uid);
  assert.equal(await acceptKindeAccountErasure(db, recovery.db, intent), true);
  assert.deepEqual(await runKindeAccountErasureAppStep(db, recovery.db, intent), { outcome: 'progress', removed: 2 });
  const env = { DB: db, RECOVERY_DB: recovery.db, CF06_ERASURE_RUN_ENABLED: 'enabled', CF06_RECOVERY_GENERATION: '2' };
  assert.deepEqual(await healthErasureWorker.scheduled(null, env), { outcome: 'awaiting-keys' });
  sqlite.exec('UPDATE health_erasure_jobs SET lease_until_ms=1');
  assert.deepEqual(await healthErasureWorker.scheduled(null, env), { outcome: 'complete', keyDisposition: 'never-issued' });

  let queries = 0;
  const count = () => { queries += 1; };
  const countedDb = d1For(sqlite, { beforeWrite: count, afterFirst: count });
  const countedRecovery = d1For(recovery.sqlite, { beforeWrite: count, afterFirst: count });
  const calls = [];
  let present = true;
  const dependencies = {
    issuer, codec, accessToken: 'synthetic.worker.token',
    async fetchImpl(request) {
      calls.push(request.method);
      if (request.method === 'DELETE') {
        present = false;
        return Response.json({ code: 'OK', message: 'Synthetic deletion acknowledgement' });
      }
      return Response.json({ code: 'OK', message: 'Synthetic lookup', users: present ? [{ id: subject }] : [] });
    },
  };
  assert.deepEqual(await runKindeAccountErasureSweepTick(countedDb, countedRecovery, 2, dependencies), {
    outcome: 'checkpointed', result: { outcome: 'provider-acknowledged' },
  });
  assert.deepEqual(calls, ['GET', 'DELETE']);
  assert.ok(queries <= 45, `D1 statements in full provider sweep: ${queries}`);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_completions').get().n, 0);
  assert.deepEqual(await runKindeAccountErasureSweepTick(db, recovery.db, 2, dependencies), {
    outcome: 'checkpointed', result: { outcome: 'idle' },
  });
  queries = 0;
  const complete = await runKindeAccountErasureSweepTick(countedDb, countedRecovery, 2, dependencies);
  assert.equal(complete.outcome, 'checkpointed');
  assert.equal(complete.result.outcome, 'complete');
  assert.ok(queries <= 45, `D1 statements in final provider sweep: ${queries}`);
  assert.deepEqual(calls, ['GET', 'DELETE', 'GET']);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_completions').get().n, 1);
  const statusRequest = new Request('https://candidate.invalid/api/auth/kinde/deletion/status', {
    headers: { cookie: '__Host-logbook_delete_receipt=' + receiptToken },
  });
  const terminal = await readKindeDeletionStatus(statusRequest, db, recovery.db, 2);
  assert.equal(terminal.status, 200);
  assert.deepEqual(await terminal.json(), {
    state: 'complete', receipt: intent.receiptHash.slice(0, 16),
    completedAtMs: complete.result.completedAtMs,
  });
  assert.equal(terminal.headers.has('x-logbook-deletion-receipt-binding'), false);
  assert.equal((await readKindeDeletionStatus(statusRequest, db, recovery.db, 3)).status, 503);
  statusRequest.headers.set('x-logbook-deletion-receipt-binding', intent.receiptHash);
  const bound = await readKindeDeletionStatus(statusRequest, db, recovery.db, 2);
  assert.equal(bound.status, 200);
  assert.equal(bound.headers.get('x-logbook-deletion-receipt-binding'), intent.receiptHash);
  assert.equal((await readKindeDeletionStatus(statusRequest, db, recovery.db, 3)).status, 503);
  statusRequest.headers.set('x-logbook-deletion-receipt-binding', 'f'.repeat(64));
  const substituted = await readKindeDeletionStatus(statusRequest, db, recovery.db, 2);
  assert.equal(substituted.status, 404);
  assert.equal(substituted.headers.has('x-logbook-deletion-receipt-binding'), false);
});

void test('a recovery generation change during Management lookup withholds DELETE and permits a fresh retry', async (t) => {
  const { db, sqlite, attempt, identity, write, codec } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  await write(db, identity);
  const intent = await recordKindeAccountErasureIntent(db, deletionRequestProof(attempt));
  assert.equal(await acceptKindeAccountErasure(db, recovery.db, intent), true);
  assert.deepEqual(await runKindeAccountErasureAppStep(db, recovery.db, intent), { outcome: 'progress', removed: 2 });
  let interrupt = true;
  let present = true;
  const calls = [];
  const dependencies = {
    issuer, codec, accessToken: 'synthetic.worker.token',
    async fetchImpl(request) {
      calls.push(request.method);
      if (request.method === 'DELETE') {
        present = false;
        return Response.json({ code: 'OK', message: 'Synthetic delete' });
      }
      if (interrupt) {
        recovery.sqlite.exec("UPDATE recovery_control SET mode='sealed', generation=3");
        recovery.sqlite.exec("UPDATE recovery_control SET mode='open', generation=4");
      }
      return Response.json({ code: 'OK', message: 'Synthetic lookup', users: present ? [{ id: subject }] : [] });
    },
  };
  await assert.rejects(runKindeAccountErasureProviderStep(db, recovery.db, intent, dependencies),
    /independent-recovery-fence-unavailable/);
  assert.deepEqual(calls, ['GET']);
  assert.equal(sqlite.prepare('SELECT delete_started_at_ms FROM kinde_account_erasure_provider_progress').get().delete_started_at_ms, null);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_completions').get().n, 0);
  sqlite.exec('UPDATE kinde_account_erasure_provider_progress SET lease_until_ms=1');
  interrupt = false;
  assert.deepEqual(await runKindeAccountErasureProviderStep(db, recovery.db, intent, dependencies),
    { outcome: 'provider-acknowledged' });
  assert.equal((await runKindeAccountErasureProviderStep(db, recovery.db, intent, dependencies)).outcome, 'complete');
  assert.deepEqual(calls, ['GET', 'GET', 'DELETE', 'GET']);
});

void test('a lost Management acknowledgement and lookup absence alone cannot finalize account erasure', async (t) => {
  const { db, sqlite, attempt, identity, write, codec } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  await write(db, identity);
  const intent = await recordKindeAccountErasureIntent(db, deletionRequestProof(attempt));
  assert.equal(await acceptKindeAccountErasure(db, recovery.db, intent), true);
  const calls = [];
  let present = true;
  const dependencies = {
    issuer, codec, accessToken: 'synthetic.worker.token',
    async fetchImpl(request) {
      calls.push(request.method);
      if (request.method === 'DELETE') {
        present = false;
        throw new Error('synthetic unknown outcome');
      }
      return Response.json({ code: 'OK', message: 'Synthetic lookup', users: present ? [{ id: subject }] : [] });
    },
  };
  await runKindeAccountErasureProviderStep(db, recovery.db, intent, dependencies);
  assert.deepEqual(await runKindeAccountErasureProviderStep(db, recovery.db, intent, dependencies), { outcome: 'provider-unconfirmed' });
  sqlite.exec('UPDATE kinde_account_erasure_provider_progress SET lease_until_ms=1');
  assert.deepEqual(await runKindeAccountErasureProviderStep(db, recovery.db, intent, dependencies), { outcome: 'provider-reconciliation-required' });
  assert.deepEqual(calls, ['GET', 'DELETE', 'GET']);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_completions').get().n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_erasure_targets').get().n, 1);
});

void test('a Kinde-signed exact-owner deletion event reconciles a lost DELETE reply, with no invented ACK', async (t) => {
  const { db, sqlite, attempt, identity, write, codec } = await deletionAttemptFixture(t);
  const recovery = openRecoveryFixture(t);
  await write(db, identity);
  const intent = await recordKindeAccountErasureIntent(db, deletionRequestProof(attempt));
  assert.equal(await acceptKindeAccountErasure(db, recovery.db, intent), true);

  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const handler = createKindeHttpHandler({ keySet: async () => publicKey });
  const origin = 'https://thelogbook.me';
  const privateEnv = {
    DB: db, APP_ORIGIN: origin, KINDE_ISSUER: issuer,
    CF06_KINDE_WEBHOOK_ENABLED: 'enabled',
    AUTH_RATE_LIMITER: { limit: async ({ key }) => {
      assert.equal(key, 'oauth:signed-webhook:unattributed');
      return { success: true };
    } },
  };
  let forwarded = 0;
  const publicEnv = { APP_ORIGIN: origin, KINDE_HTTP: { fetch: request => {
    forwarded++;
    assert.equal(request.headers.has('authorization'), false);
    assert.equal(request.headers.has('cookie'), false);
    assert.equal(request.headers.has('origin'), false);
    assert.equal(request.headers.get('content-type'), 'application/jwt');
    return handler(request, privateEnv);
  } } };
  let sequence = 0;
  const signed = async (eventSubject = subject, when = Date.now()) => new SignJWT({
    type: 'user.deleted', event_id: 'event_test_' + (++sequence),
    event_timestamp: new Date(when).toISOString(), timestamp: new Date(when).toISOString(),
    data: { user: { id: eventSubject } },
  }).setProtectedHeader({ alg: 'RS256', kid: 'synthetic-webhook-key' }).sign(privateKey);
  const deliver = async token => frontend.fetch(new Request(origin + '/api/auth/kinde/deletion/event', {
    method: 'POST',
    headers: {
      'content-type': 'application/jwt', origin: issuer, 'sec-fetch-site': 'cross-site',
      cookie: 'user-controlled-ignored', authorization: 'Bearer user-controlled-ignored',
    }, body: token,
  }), publicEnv);

  const early = await signed();
  privateEnv.CF06_KINDE_WEBHOOK_ENABLED = undefined;
  assert.equal((await deliver(early)).status, 404);
  privateEnv.CF06_KINDE_WEBHOOK_ENABLED = 'enabled';
  assert.equal((await frontend.fetch(new Request(origin + '/api/auth/kinde/deletion/event', {
    method: 'POST', headers: { 'content-type': 'application/jwt', 'content-length': '32769' },
    body: 'invalid',
  }), publicEnv)).status, 413);
  assert.equal((await deliver(early)).status, 200);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_provider_events').get().n, 0);
  assert.deepEqual(await runKindeAccountErasureAppStep(db, recovery.db, intent), {
    outcome: 'progress', removed: 2,
  });
  const calls = [];
  let present = true;
  const dependencies = {
    issuer, codec, accessToken: 'synthetic.worker.token',
    async fetchImpl(request) {
      calls.push(request.method);
      if (request.method === 'DELETE') {
        present = false;
        throw Error('synthetic DELETE reply lost after Kinde removed subject');
      }
      return Response.json({ code: 'OK', message: 'Synthetic lookup', users: present ? [{ id: subject }] : [] });
    },
  };
  assert.deepEqual(await runKindeAccountErasureProviderStep(db, recovery.db, intent, dependencies), {
    outcome: 'provider-unconfirmed',
  });
  sqlite.exec('UPDATE kinde_account_erasure_provider_progress SET lease_until_ms = 1');
  assert.deepEqual(await runKindeAccountErasureProviderStep(db, recovery.db, intent, dependencies), {
    outcome: 'provider-reconciliation-required',
  });
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_completions').get().n, 0);
  const targetAbsentButUnproven = sqlite.prepare('SELECT delete_acknowledged_at_ms AS ack FROM kinde_account_erasure_provider_progress').get();
  assert.equal(targetAbsentButUnproven.ack, null);

  const wrongOwner = await signed('kp_another-deleted-subject');
  assert.equal((await deliver(wrongOwner)).status, 200);
  const preDelete = await signed(subject, Date.now() - 60_000);
  assert.equal((await deliver(preDelete)).status, 200);
  const valid = await signed();
  const keysOffline = createKindeHttpHandler({ keySet: async () => {
    throw new TypeError('synthetic JWKS temporarily unavailable');
  } });
  assert.equal((await keysOffline(new Request(origin + '/api/auth/kinde/deletion/event', {
    method: 'POST', headers: { 'content-type': 'application/jwt' }, body: valid,
  }), privateEnv)).status, 503);
  const tampered = valid.split('.');
  tampered[1] = tampered[1].slice(0, -2) + 'ab';
  assert.equal((await deliver(tampered.join('.'))).status, 400);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_provider_events').get().n, 0);

  const uncertainDb = d1For(sqlite, { afterWrite(sql) {
    if (sql.includes('INSERT INTO kinde_account_erasure_provider_events')) throw Error('synthetic D1 reply lost');
  } });
  privateEnv.DB = uncertainDb;
  assert.equal((await deliver(valid)).status, 200);
  privateEnv.DB = db;
  assert.equal((await deliver(valid)).status, 200);
  assert.equal(forwarded, 7);
  const receipt = sqlite.prepare('SELECT * FROM kinde_account_erasure_provider_events').get();
  assert.equal(receipt.uid, identity.uid);
  assert.match(receipt.event_id, /^event_test_/);
  assert.match(receipt.jwt_sha256, /^[0-9a-f]{64}$/);
  assert.equal('subject' in receipt, false);
  assert.equal('jwt' in receipt, false);
  assert.throws(() => sqlite.prepare('UPDATE kinde_account_erasure_provider_events SET event_at_ms=1 WHERE uid=?')
    .run(identity.uid), /kinde-provider-event-immutable/);
  assert.throws(() => sqlite.prepare('DELETE FROM kinde_account_erasure_provider_events WHERE uid=?')
    .run(identity.uid), /kinde-provider-event-immutable/);

  sqlite.exec('UPDATE kinde_account_erasure_provider_progress SET lease_until_ms = 1');
  const complete = await runKindeAccountErasureProviderStep(db, recovery.db, intent, dependencies);
  assert.equal(complete.outcome, 'complete');
  assert.ok(complete.completedAtMs > 0);
  assert.deepEqual(calls, ['GET', 'DELETE', 'GET', 'GET']);
  assert.equal(sqlite.prepare('SELECT status FROM auth_principals WHERE uid=?').get(identity.uid).status, 'deleted');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_erasure_targets').get().n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_completions').get().n, 1);
  assert.equal(sqlite.prepare('SELECT delete_acknowledged_at_ms AS ack FROM kinde_account_erasure_provider_progress').get().ack, null);
  const anotherSignedAttempt = await new SignJWT({
    type: 'user.deleted', event_id: receipt.event_id,
    event_timestamp: new Date(receipt.event_at_ms).toISOString(),
    timestamp: new Date(Math.max(Date.now(), receipt.event_at_ms) + 2).toISOString(),
    source: 'api', data: { user: { id: subject } },
  }).setProtectedHeader({ alg: 'RS256', kid: 'synthetic-webhook-key' }).sign(privateKey);
  assert.notEqual(anotherSignedAttempt, valid);
  assert.equal((await deliver(anotherSignedAttempt)).status, 200);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM kinde_account_erasure_provider_events').get().n, 1);
  assert.equal(sqlite.prepare('SELECT jwt_sha256 FROM kinde_account_erasure_provider_events').get().jwt_sha256,
    receipt.jwt_sha256);
});

void test('requests full profile erasure only after proof for the exact linked owner', async () => {
  const uid = await deriveKindeOwnerId(issuer, subject);
  const token = 'synthetic.worker.token';
  const phases = [];
  const { requestErasure } = createKindeErasureManagement({
    issuer,
    async proveTerminalFence(owner) {
      assert.equal(owner, uid);
      phases.push('fenced');
      return true;
    },
    async fetchImpl(request) {
      phases.push('management');
      const url = new URL(request.url);
      assert.equal(url.origin, issuer);
      assert.equal(url.pathname, '/api/v1/user');
      assert.deepEqual([...url.searchParams], [['id', subject], ['is_delete_profile', 'true']]);
      assert.equal(request.method, 'DELETE');
      assert.equal(request.redirect, 'manual');
      assert.equal(request.headers.get('authorization'), 'Bearer ' + token);
      assert.equal(request.body, null);
      return Response.json({ code: 'OK', message: 'Synthetic acknowledgement' });
    },
  });
  assert.equal(await requestErasure({ uid, subject, accessToken: token }), 'acknowledged');
  assert.deepEqual(phases, ['fenced', 'management']);
});

void test('withholds the operation on mismatched identity, invalid token or missing durable fence', async () => {
  const uid = await deriveKindeOwnerId(issuer, subject);
  for (const proveTerminalFence of [async () => false, async () => { throw new Error('D1 unavailable'); }]) {
    let calls = 0;
    const fetchImpl = async () => { calls += 1; return Response.json({ code: 'OK', message: 'Synthetic' }); };
    const { requestErasure, readPresence } = createKindeErasureManagement({ issuer, fetchImpl, proveTerminalFence });
    const target = { uid, subject, accessToken: 'synthetic.worker.token' };
    assert.equal(await requestErasure(target), 'withheld');
    assert.equal(await requestErasure({ ...target, subject: 'kp_foreign' }), 'withheld');
    assert.equal(await requestErasure({ ...target, accessToken: 'invalid\nheader' }), 'withheld');
    assert.equal(await readPresence(target), 'withheld');
    assert.equal(calls, 0);
    assert.throws(() => createKindeErasureManagement({
      issuer: 'https://other.test', fetchImpl, proveTerminalFence,
    }), /kinde-erasure-management-unavailable/);
  }
});

void test('never interprets ambiguous provider results as account erasure', async () => {
  const uid = await deriveKindeOwnerId(issuer, subject);
  const target = { uid, subject, accessToken: 'synthetic.worker.token' };
  const responseFactories = [
    ...[204, 401, 403, 404, 429, 500].map(status => () => new Response(null, { status })),
    () => new Response(null, { status: 302, headers: { location: 'https://another.example/profile' } }),
    () => new Response('proxy page', { headers: { 'content-type': 'text/html' } }),
    () => new Response('invalid json', { headers: { 'content-type': 'application/json' } }),
    () => Response.json({ code: 'ERROR', message: 'Rejected' }),
    () => Response.json({ code: 'OK', message: 'x'.repeat(2048) }),
    () => { throw new Error('reply lost after a synthetic submission'); },
  ];
  for (const response of responseFactories) {
    let calls = 0;
    const { requestErasure } = createKindeErasureManagement({
      issuer,
      async proveTerminalFence() { return true; },
      async fetchImpl() { calls += 1; return response(); },
    });
    assert.equal(await requestErasure(target), 'unconfirmed');
    assert.equal(calls, 1);
  }
});

void test('readback after a lost delete reply uses an exact uncached Kinde profile listing', async () => {
  const uid = await deriveKindeOwnerId(issuer, subject);
  const observedMethods = [];
  let present = true;
  const target = { uid, subject, accessToken: 'synthetic.worker.token' };
  const management = createKindeErasureManagement({
    issuer, async proveTerminalFence(owner) { return owner === uid; },
    async fetchImpl(request) {
      observedMethods.push(request.method);
      const url = new URL(request.url);
      if (request.method === 'DELETE') {
        present = false;
        throw new Error('synthetic response lost after submission');
      }
      assert.equal(url.origin, issuer);
      assert.equal(url.pathname, '/api/v1/users');
      assert.deepEqual([...url.searchParams], [['user_id', subject], ['page_size', '1']]);
      assert.equal(request.cache, 'no-store');
      assert.equal(request.redirect, 'manual');
      return Response.json({ code: 'OK', message: 'Synthetic exact lookup', users: present ? [{ id: subject }] : [] });
    },
  });
  assert.equal(await management.readPresence(target), 'present');
  assert.equal(await management.requestErasure(target), 'unconfirmed');
  assert.equal(await management.readPresence(target), 'absent');
  assert.deepEqual(observedMethods, ['GET', 'DELETE', 'GET']);
});

void test('a missing endpoint, foreign result or incomplete exact listing never proves absence', async () => {
  const uid = await deriveKindeOwnerId(issuer, subject);
  const target = { uid, subject, accessToken: 'synthetic.worker.token' };
  for (const response of [
    new Response(null, { status: 404 }),
    new Response(null, { status: 403 }),
    Response.json({ code: 'OK', message: 'Synthetic page', users: [], next_token: 'another-page' }),
    Response.json({ code: 'OK', message: 'Synthetic invalid', users: null }),
    Response.json({ code: 'OK', message: 'Synthetic foreign result', users: [{ id: 'kp_foreign' }] }),
    Response.json({ code: 'ERROR', message: 'Synthetic authorization error', users: [] }),
  ]) {
    const { readPresence } = createKindeErasureManagement({
      issuer, async proveTerminalFence() { return true; },
      async fetchImpl() { return response; },
    });
    assert.equal(await readPresence(target), 'unconfirmed');
  }
});
