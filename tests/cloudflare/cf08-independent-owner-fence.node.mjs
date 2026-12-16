import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { RECOVERY_MIGRATIONS, verifyLocalRecoveryTarget, verifyRecoveryDenialUpgradeSql, verifyRecoveryLedger, verifyRecoverySnapshot } from '../../scripts/verify-cloudflare-recovery-d1-schema.mjs';
import { applyCurrentD1RecoverySchema, applyCurrentD1Schema } from './current-d1-schema.mjs';
import { runOneHealthErasureStep } from '../../cloudflare/jobs/health-erasure-worker.mjs';
import { armIndependentAccountErasureDenial, requireIndependentAccountAccess, requireIndependentAccountErasureDenial } from '../../cloudflare/recovery/account-erasure-denials.mjs';
import { deriveKindeOwnerId } from '../../cloudflare/auth/kinde-owner-id.mjs';
import { issueVerifiedSession } from '../../cloudflare/auth/session-issuer.mjs';
import { attempt, call, owner as fixtureOwner, withFixture } from './cf02-documents-fixture.mjs';
import { createKindeErasureTargetCodec } from '../../cloudflare/jobs/kinde-erasure-target.mjs';
import { createKindeErasureTargetWriter } from '../../cloudflare/jobs/kinde-erasure-target-store.mjs';
import { acceptKindeAccountErasure, recordKindeAccountErasureIntent } from '../../cloudflare/jobs/kinde-account-erasure-requests.mjs';
import { runKindeAccountErasureProviderStep } from '../../cloudflare/jobs/kinde-account-erasure-provider-step.mjs';
import {
  IndependentFenceUnavailableError, enrollIndependentOwner,
  recordVerifiedInitialConsent, armIndependentHealthWithdrawal,
  recordVerifiedHealthWithdrawal, recordVerifiedTerminalErasure,
  requireIndependentOwnerFence,
} from '../../cloudflare/recovery/independent-owner-fence.mjs';

class Statement {
  constructor(sqlite, sql, args = []) { this.sqlite = sqlite; this.sql = sql; this.args = args; }
  bind(...args) { return new Statement(this.sqlite, this.sql, args); }
  async first() { return this.sqlite.prepare(this.sql).get(...this.args) ?? null; }
  async all() {
    return { success: true, results: this.sqlite.prepare(this.sql).all(...this.args) };
  }
  async run() {
    const result = this.sqlite.prepare(this.sql).run(...this.args);
    return { success: true, meta: { changes: result.changes } };
  }
}
class D1Sqlite {
  constructor(sqlite) { this.sqlite = sqlite; }
  withSession(mode) { assert.equal(mode, 'first-primary'); return this; }
  prepare(sql) { return new Statement(this.sqlite, sql); }
}
function addOwner(sqlite, uid) {
  const now = Date.now() - 10000;
  sqlite.prepare("INSERT INTO auth_principals(uid,status,verified_at_ms,auth_epoch) VALUES (?,'active',?,1)")
    .run(uid, now);
  sqlite.prepare("INSERT INTO sync_subjects(uid,status,consent_revision,fence_epoch) VALUES (?,'active',1,1)")
    .run(uid);
  sqlite.prepare('INSERT INTO sync_state(uid,revision) VALUES (?,0)').run(uid);
  sqlite.prepare(`INSERT INTO health_consent_acceptances
    (uid,consent_revision,privacy_version,terms_version,accepted_at_ms,over_18_confirmed)
    VALUES (?,1,'1.3.11-draft.1','1.2.7-draft.1',?,1)`).run(uid, now);
}
function subject(sqlite, uid) {
  const row = sqlite.prepare(`SELECT uid, status, consent_revision, fence_epoch,
    erased_before_revision FROM sync_subjects WHERE uid = ?`).get(uid);
  return row && {
    uid: row.uid, status: row.status,
    consentRevision: row.consent_revision, fenceEpoch: row.fence_epoch,
    erasedBeforeRevision: row.erased_before_revision,
  };
}
function fence(sqlite, uid) {
  return sqlite.prepare('SELECT * FROM recovery_owner_fences WHERE uid=?').get(uid);
}
const rejected = promise => assert.rejects(promise, IndependentFenceUnavailableError);

void test('independent monotone fence blocks old consent after a physical application DB rollback', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'logbook-cf08-authority-'));
  const dbFile = join(dir, 'primary.sqlite');
  const oldFile = join(dir, 'before-withdrawal.sqlite');
  const fenceFile = join(dir, 'independent.sqlite');
  let app;
  let ledger;
  try {
    app = new DatabaseSync(dbFile);
    app.exec('PRAGMA foreign_keys=ON');
    applyCurrentD1Schema(app);
    ledger = new DatabaseSync(fenceFile);
    applyCurrentD1RecoverySchema(ledger);
    const appDb = new D1Sqlite(app);
    const fenceDb = new D1Sqlite(ledger);
    addOwner(app, 'owner-a');
    addOwner(app, 'owner-b');
    for (const uid of ['owner-a', 'owner-b']) {
      assert.equal((await enrollIndependentOwner(fenceDb, uid)).status, 'pending');
      assert.equal((await recordVerifiedInitialConsent(appDb, fenceDb, uid)).status, 'active');
    }
    // An independent registry starts SEALED, even for a valid app consent.
    await rejected(requireIndependentOwnerFence(fenceDb, subject(app, 'owner-a')));
    ledger.prepare("UPDATE recovery_control SET mode='open',generation=2 WHERE singleton=1").run();
    assert.equal(await requireIndependentOwnerFence(fenceDb, subject(app, 'owner-a')), 2);
    app.close();
    app = undefined;
    copyFileSync(dbFile, oldFile);

    app = new DatabaseSync(dbFile);
    app.exec('PRAGMA foreign_keys=ON');
    const currentApp = new D1Sqlite(app);
    const armed = await armIndependentHealthWithdrawal(fenceDb, subject(app, 'owner-a'));
    assert.equal(armed.status, 'blocked');
    // Crash here: the main DB is still active, but the external floor already denies fitness.
    assert.equal(subject(app, 'owner-a').status, 'active');
    await rejected(requireIndependentOwnerFence(fenceDb, subject(app, 'owner-a')));
    await rejected(recordVerifiedHealthWithdrawal(currentApp, fenceDb, 'owner-a'));
    app.prepare(`INSERT INTO health_erasure_jobs
      (uid,consent_revision,fence_epoch,requested_at_ms) VALUES (?,1,1,?)`)
      .run('owner-a', Date.now());
    assert.equal(subject(app, 'owner-a').status, 'withdrawn');
    await rejected(requireIndependentOwnerFence(fenceDb, subject(app, 'owner-a'), 'rights'));
    assert.equal((await recordVerifiedHealthWithdrawal(currentApp, fenceDb, 'owner-a')).status, 'withdrawn');
    assert.equal(await requireIndependentOwnerFence(fenceDb, subject(app, 'owner-a'), 'rights'), 2);
    assert.equal((await runOneHealthErasureStep(currentApp)).outcome, 'awaiting-keys');
    app.prepare(`UPDATE health_erasure_jobs SET lease_until_ms = ?
      WHERE uid = ? AND status = 'processing'`).run(Date.now() - 1000, 'owner-a');
    assert.deepEqual(await runOneHealthErasureStep(currentApp),
      { outcome: 'complete', keyDisposition: 'never-issued' });
    const closed = await recordVerifiedTerminalErasure(currentApp, fenceDb, 'owner-a');
    assert.equal(closed.consentRevision, 2);
    assert.equal(closed.erasedBeforeRevision, 2);
    assert.equal(fence(ledger, 'owner-a').fence_epoch, 2);
    assert.equal(fence(ledger, 'owner-b').status, 'active');

    app.close();
    app = undefined;
    copyFileSync(oldFile, dbFile);
    app = new DatabaseSync(dbFile);
    app.exec('PRAGMA foreign_keys=ON');
    assert.equal(subject(app, 'owner-a').status, 'active');
    assert.equal(subject(app, 'owner-a').consentRevision, 1);
    await rejected(requireIndependentOwnerFence(fenceDb, subject(app, 'owner-a')));
    assert.equal(await requireIndependentOwnerFence(fenceDb, subject(app, 'owner-b')), 2);
    await rejected(recordVerifiedTerminalErasure(new D1Sqlite(app), fenceDb, 'owner-a'));
    assert.equal(fence(ledger, 'owner-a').erased_before_revision, 2);
    ledger.prepare("UPDATE recovery_control SET mode='sealed',generation=3 WHERE singleton=1").run();
    await rejected(requireIndependentOwnerFence(fenceDb, subject(app, 'owner-a')));
    await rejected(requireIndependentOwnerFence(fenceDb, subject(app, 'owner-b')));
  } finally {
    app?.close();
    ledger?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

void test('runtime enrollment and initial consent reject a seal/reopen between registry proof and write', async () => {
  const app = new DatabaseSync(':memory:');
  const ledger = new DatabaseSync(':memory:');
  try {
    applyCurrentD1Schema(app);
    applyCurrentD1RecoverySchema(ledger);
    const db = new D1Sqlite(ledger);
    const appDb = new D1Sqlite(app);
    ledger.exec("UPDATE recovery_control SET mode='open', generation=2");
    addOwner(app, 'owner-a');
    const reopen = () => {
      ledger.exec("UPDATE recovery_control SET mode='sealed', generation=generation+1");
      ledger.exec("UPDATE recovery_control SET mode='open', generation=generation+1");
    };
    const interrupt = (needle) => ({ withSession(mode) {
      const real = db.withSession(mode);
      return { prepare(sql) {
        const statement = real.prepare(sql);
        if (sql.includes(needle)) reopen();
        return statement;
      } };
    } });
    await rejected(enrollIndependentOwner(interrupt('INSERT INTO recovery_owner_fences'), 'owner-a', 1,
      { requireOpen: true }));
    assert.equal(fence(ledger, 'owner-a'), undefined);
    await enrollIndependentOwner(db, 'owner-a', 1, { requireOpen: true });
    await rejected(recordVerifiedInitialConsent(appDb, interrupt('UPDATE recovery_owner_fences'), 'owner-a',
      { requireOpen: true }));
    assert.equal(fence(ledger, 'owner-a').status, 'pending');
    assert.equal(fence(ledger, 'owner-a').change_seq, 1);
    assert.equal((await recordVerifiedInitialConsent(appDb, db, 'owner-a', { requireOpen: true })).status, 'active');
  } finally { app.close(); ledger.close(); }
});

void test('terminal proof cannot cross a recovery generation or be acknowledged after the registry seals', async () => {
  for (const interruption of ['before-proof', 'before-write', 'after-write']) {
    const app = new DatabaseSync(':memory:');
    const ledger = new DatabaseSync(':memory:');
    try {
      applyCurrentD1Schema(app);
      applyCurrentD1RecoverySchema(ledger);
      const appDb = new D1Sqlite(app);
      const db = new D1Sqlite(ledger);
      ledger.exec("UPDATE recovery_control SET mode='open', generation=2");
      addOwner(app, 'owner-a');
      await enrollIndependentOwner(db, 'owner-a');
      await recordVerifiedInitialConsent(appDb, db, 'owner-a');
      await armIndependentHealthWithdrawal(db, subject(app, 'owner-a'));
      app.prepare('INSERT INTO health_erasure_jobs (uid,consent_revision,fence_epoch,requested_at_ms) VALUES (?,1,1,?)')
        .run('owner-a', Date.now());
      assert.deepEqual(await runOneHealthErasureStep(appDb), { outcome: 'awaiting-keys' });
      app.prepare('UPDATE health_erasure_jobs SET lease_until_ms=?').run(Date.now()-1000);
      assert.deepEqual(await runOneHealthErasureStep(appDb), { outcome: 'complete', keyDisposition: 'never-issued' });
      const seal = () => ledger.exec("UPDATE recovery_control SET mode='sealed', generation=generation+1");
      const open = () => ledger.exec("UPDATE recovery_control SET mode='open', generation=generation+1");
      const proofDb = { withSession(mode) {
        if (interruption === 'before-proof') { seal(); open(); }
        return appDb.withSession(mode);
      } };
      const interrupted = { withSession(mode) {
        const real = db.withSession(mode);
        return { prepare(sql) {
          const statement = real.prepare(sql);
          if (!sql.includes('UPDATE recovery_owner_fences')) return statement;
          return { bind(...args) { return { async first() {
            if (interruption === 'before-write') { seal(); open(); }
            const result = await statement.bind(...args).first();
            if (interruption === 'after-write') seal();
            return result;
          } }; } };
        } };
      } };
      await rejected(recordVerifiedTerminalErasure(proofDb, interrupted, 'owner-a'));
      assert.equal(fence(ledger, 'owner-a').erased_before_revision, interruption === 'after-write' ? 2 : 0);
      if (interruption === 'after-write') {
        await rejected(recordVerifiedTerminalErasure(appDb, db, 'owner-a'));
        open();
      }
      assert.equal((await recordVerifiedTerminalErasure(appDb, db, 'owner-a')).erasedBeforeRevision, 2);
      assert.equal(fence(ledger, 'owner-a').change_seq, 4);
    } finally { app.close(); ledger.close(); }
  }
});

void test('missing, unavailable or altered external proof and duplicate enrollment fail closed', async () => {
  const ledger = new DatabaseSync(':memory:');
  try {
    applyCurrentD1RecoverySchema(ledger);
    const db = new D1Sqlite(ledger);
    const subjectA = {
      uid: 'owner-a', status: 'active', consentRevision: 1,
      fenceEpoch: 1, erasedBeforeRevision: 0,
    };
    await rejected(requireIndependentOwnerFence(db, subjectA));
    await rejected(requireIndependentOwnerFence(null, subjectA));
    await rejected(requireIndependentOwnerFence({ withSession() { throw Error('quota-outage'); } }, subjectA));
    await rejected(requireIndependentOwnerFence(db, { ...subjectA, uid: 'owner-b' }));
    await rejected(enrollIndependentOwner(db, '../untrusted'));
    assert.equal((await enrollIndependentOwner(db, 'owner-a')).status, 'pending');
    assert.equal((await enrollIndependentOwner(db, 'owner-a')).status, 'pending');
    await rejected(enrollIndependentOwner(db, 'owner-a', 2));
    await rejected(enrollIndependentOwner(db, 'new-owner', 2));
    assert.equal(fence(ledger, 'new-owner'), undefined);
    await rejected(armIndependentHealthWithdrawal(db, { ...subjectA, uid: 'unenrolled' }));
    await rejected(armIndependentHealthWithdrawal(db, { ...subjectA, fenceEpoch: 2 }));
    const original = fence(ledger, 'owner-a');
    assert.equal(original.status, 'pending');
    assert.throws(() => ledger.prepare(
      "UPDATE recovery_owner_fences SET status='active', consent_revision=2, change_seq=2 WHERE uid='owner-a'"
    ).run(), /recovery-fence-regression/);
    assert.throws(() => ledger.prepare(
      "DELETE FROM recovery_owner_fences WHERE uid='owner-a'"
    ).run(), /recovery-owner-immutable/);
    assert.throws(() => ledger.prepare(
      "UPDATE recovery_control SET mode='open',generation=1 WHERE singleton=1"
    ).run(), /recovery-control-regression/);
    assert.equal(ledger.prepare('PRAGMA recursive_triggers').get().recursive_triggers, 0);
    assert.throws(() => ledger.prepare(
      "INSERT OR REPLACE INTO recovery_control(singleton,mode,generation) VALUES (1,'open',2)"
    ).run(), /recovery-control-exists/);
    assert.deepEqual({ ...ledger.prepare('SELECT mode,generation FROM recovery_control').get() },
      { mode: 'sealed', generation: 1 });
    assert.throws(() => ledger.prepare(
      "INSERT OR REPLACE INTO recovery_owner_fences VALUES ('owner-a','pending',0,1,0,1)"
    ).run(), /recovery-owner-exists/);
    assert.throws(() => ledger.prepare(
      "INSERT OR IGNORE INTO recovery_owner_fences VALUES ('owner-a','pending',0,1,0,1)"
    ).run(), /recovery-owner-exists/);
    assert.equal(fence(ledger, 'owner-a').status, 'pending');
    assert.equal(fence(ledger, 'owner-a').change_seq, 1);
  } finally { ledger.close(); }
});

void test('duplicate or late write does not undo a durable independent deny', async () => {
  const ledger = new DatabaseSync(':memory:');
  try {
    applyCurrentD1RecoverySchema(ledger);
    const fenceDb = new D1Sqlite(ledger);
    const a = {
      uid: 'owner-a', status: 'active', consentRevision: 1,
      fenceEpoch: 1, erasedBeforeRevision: 0,
    };
    await enrollIndependentOwner(fenceDb, 'owner-a');
    ledger.prepare(`UPDATE recovery_owner_fences SET status='active',
      consent_revision=1,change_seq=2 WHERE uid='owner-a'`).run();
    // A prepared sealed registry must not publish a live withdrawal.
    await rejected(armIndependentHealthWithdrawal(fenceDb, a));
    assert.equal(fence(ledger, 'owner-a').status, 'active');
    ledger.prepare("UPDATE recovery_control SET mode='open',generation=2 WHERE singleton=1").run();
    const blocked = await armIndependentHealthWithdrawal(fenceDb, a);
    assert.equal(blocked.status, 'blocked');
    assert.deepEqual(await armIndependentHealthWithdrawal(fenceDb, a), blocked);
    assert.equal(fence(ledger, 'owner-a').change_seq, 3);
    assert.throws(() => ledger.prepare(`UPDATE recovery_owner_fences
      SET status='active',change_seq=4 WHERE uid='owner-a'`).run(),
      /recovery-fence-regression/);
    assert.equal(fence(ledger, 'owner-a').status, 'blocked');
    ledger.prepare("UPDATE recovery_control SET mode='sealed',generation=3 WHERE singleton=1").run();
    await rejected(armIndependentHealthWithdrawal(fenceDb, a, 2));
    ledger.prepare("UPDATE recovery_control SET mode='open',generation=4 WHERE singleton=1").run();
    await rejected(armIndependentHealthWithdrawal(fenceDb, a, 2));
    assert.equal(fence(ledger, 'owner-a').change_seq, 3);
    await rejected(requireIndependentOwnerFence(fenceDb, a));
    await rejected(requireIndependentOwnerFence(fenceDb,
      { ...a, uid: 'owner-b' }, 'rights'));
  } finally { ledger.close(); }
});

void test('isolated migration manifest cannot route traffic or bind the primary D1', () => {
  const cfg = JSON.parse(readFileSync(new URL(
    '../../cloudflare/recovery/wrangler.isolated.jsonc', import.meta.url), 'utf8'));
  assert.equal(cfg.name, 'thelogbook-cf08-fence-schema-isolated');
  assert.equal(cfg.workers_dev, false);
  assert.equal(cfg.preview_urls, false);
  for (const forbidden of ['main', 'routes', 'route', 'triggers', 'assets', 'services', 'vars']) {
    assert.equal(Object.hasOwn(cfg, forbidden), false);
  }
  assert.equal(cfg.d1_databases?.length, 1);
  assert.deepEqual(cfg.d1_databases[0], {
    binding: 'RECOVERY_DB',
    database_name: 'thelogbook-cf08-fence-eu-isolated-20261116',
    database_id: '19dad53f-0dda-4503-b161-758ac8cb7b21',
    migrations_dir: './migrations',
  });
});

void test('REST-2: an obsolete database image loses a newer principal and session', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'logbook-cf08-new-principal-'));
  const snapshotPath = join(dir, 'before-identity-only.sqlite');
  const app = new DatabaseSync(':memory:');
  const ledger = new DatabaseSync(':memory:');
  let restored;
  try {
    app.exec('PRAGMA foreign_keys=ON');
    applyCurrentD1Schema(app);
    applyCurrentD1RecoverySchema(ledger);
    const recovery = new D1Sqlite(ledger);
    const primary = new D1Sqlite(app);
    addOwner(app, 'owner-a');
    await enrollIndependentOwner(recovery, 'owner-a');
    await recordVerifiedInitialConsent(primary, recovery, 'owner-a');
    app.prepare('VACUUM INTO ?').run(snapshotPath);

    const newUid = 'k_' + 'q'.repeat(43);
    app.prepare("INSERT INTO auth_principals(uid,status,verified_at_ms,auth_epoch) VALUES (?,'active',?,1)")
      .run(newUid, Date.now() - 10_000);
    await issueVerifiedSession(primary, newUid);
    const principalCount = sqlite => sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals WHERE uid=?')
      .get(newUid).n;
    const sessionCount = sqlite => sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions WHERE uid=?')
      .get(newUid).n;
    assert.equal(principalCount(app), 1);
    assert.equal(sessionCount(app), 1);

    restored = new DatabaseSync(snapshotPath);
    restored.exec('PRAGMA foreign_keys=ON');
    assert.equal(principalCount(restored), 0);
    assert.equal(sessionCount(restored), 0);
    // The independent ledger contains no evidence of the newer identity.
    // An obsolete image cannot be used to reconstruct it.
    assert.equal(fence(ledger, newUid), undefined);
    assert.equal(principalCount(app), 1);
    assert.equal(sessionCount(app), 1);
  } finally {
    restored?.close();
    app.close();
    ledger.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

void test('REST-2: an acknowledged encrypted commit disappears after a whole-D1 rollback without changing independent owner floors', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'logbook-cf08-receipt-rollback-'));
  const snapshotPath = join(dir, 'before-ack.sqlite');
  try {
    await withFixture(async (db, _second, fence) => {
      const current = new D1Sqlite(db.sqlite);
      const independent = new D1Sqlite(fence.sqlite);
      addOwner(db.sqlite, 'owner-a');
      await enrollIndependentOwner(independent, 'owner-a');
      await recordVerifiedInitialConsent(current, independent, 'owner-a');

      // SQLite's real trigger/receipt contract is exercised by the same
      // candidate Worker used for normal encrypted commits, not direct inserts.
      db.sqlite.prepare('VACUUM INTO ?').run(snapshotPath);
      const batchId = 'batch000000008802';
      const commit = await call(db, 'commit', attempt(batchId, 1, 0,
        ['nutrition_months/2026-12']));
      assert.equal(commit.status, 200);
      const state = sqlite => sqlite.prepare('SELECT revision FROM sync_state WHERE uid=?')
        .get(fixtureOwner).revision;
      const receipt = sqlite => sqlite.prepare('SELECT committed_revision FROM sync_receipts WHERE uid=? AND batch_id=?')
        .get(fixtureOwner, batchId);
      const document = sqlite => sqlite.prepare('SELECT envelope_json,revision FROM sync_documents WHERE uid=? AND path=?')
        .get(fixtureOwner, 'nutrition_months/2026-12');
      assert.equal(state(db.sqlite), 1);
      assert.equal(receipt(db.sqlite)?.committed_revision, 1);
      assert.equal(document(db.sqlite)?.revision, 1);

      fence.sqlite.prepare("UPDATE recovery_control SET mode='sealed',generation=3 WHERE singleton=1").run();
      const restored = new DatabaseSync(snapshotPath);
      try {
        restored.exec('PRAGMA foreign_keys=ON');
        assert.equal(state(restored), 0);
        assert.equal(receipt(restored), undefined);
        assert.equal(document(restored), undefined);
        assert.deepEqual(subject(restored, fixtureOwner), subject(db.sqlite, fixtureOwner));
        assert.equal(state(db.sqlite), 1);
        assert.equal(receipt(db.sqlite)?.committed_revision, 1);
        assert.equal(document(db.sqlite)?.revision, 1);
      } finally {
        restored.close();
      }
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test('an obsolete database image loses a second owner session despite unchanged independent health floors', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'logbook-cf08-cross-owner-'));
  const snapshotPath = join(dir, 'old-application.sqlite');
  const app = new DatabaseSync(':memory:');
  const ledger = new DatabaseSync(':memory:');
  let restored;
  try {
    app.exec('PRAGMA foreign_keys=ON');
    applyCurrentD1Schema(app);
    applyCurrentD1RecoverySchema(ledger);
    const recovery = new D1Sqlite(ledger);
    for (const uid of ['owner-a', 'owner-b']) {
      addOwner(app, uid);
      await enrollIndependentOwner(recovery, uid);
      await recordVerifiedInitialConsent(new D1Sqlite(app), recovery, uid);
    }
    app.prepare('VACUUM INTO ?').run(snapshotPath);

    // A legitimate account session arrives after the snapshot; neither
    // health-consent floor changes, so the independent ledger cannot witness it.
    await issueVerifiedSession(new D1Sqlite(app), 'owner-b');
    const sessions = db => db.prepare('SELECT COUNT(*) AS n FROM auth_sessions WHERE uid = ?')
      .get('owner-b').n;
    assert.equal(sessions(app), 1);

    restored = new DatabaseSync(snapshotPath);
    restored.exec('PRAGMA foreign_keys=ON');
    assert.equal(sessions(restored), 0);
    assert.deepEqual(subject(restored, 'owner-b'), subject(app, 'owner-b'));
    assert.equal(fence(ledger, 'owner-b').status, 'active');
    assert.equal(sessions(app), 1);
  } finally {
    restored?.close();
    app.close();
    ledger.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

void test('CF-08 limitation: an intact older Recovery image can match the pin but lack a later irreversible denial', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'logbook-cf08-recovery-image-'));
  const ledger = new DatabaseSync(join(dir, 'current.sqlite'));
  const snapshot = join(dir, 'before-denial.sqlite');
  let older;
  t.after(() => {
    older?.close();
    ledger.close();
    rmSync(dir, { recursive: true, force: true });
  });
  applyCurrentD1RecoverySchema(ledger);
  ledger.exec("UPDATE recovery_control SET mode='open', generation=2");
  const uid = await deriveKindeOwnerId('https://synthetic-tenant.kinde.com', 'kp_recovery-image');
  const current = new D1Sqlite(ledger);
  assert.equal(await requireIndependentAccountAccess(current, uid, 2), 2);
  ledger.prepare('VACUUM INTO ?').run(snapshot);
  ledger.prepare('INSERT INTO recovery_account_erasure_denials (uid,intent_digest) VALUES (?,?)')
    .run(uid, '9'.repeat(64));
  await rejected(requireIndependentAccountAccess(current, uid, 2));

  // This is a counterexample to readiness inferred from a pin or an integrity
  // check, not a supported restore flow. The runtime cannot infer a decision
  // absent from the entire independent registry at the same generation.
  older = new DatabaseSync(snapshot, { readOnly: true });
  assert.equal(older.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.equal(older.prepare('SELECT COUNT(*) AS n FROM recovery_account_erasure_denials').get().n, 0);
  assert.equal(ledger.prepare('SELECT COUNT(*) AS n FROM recovery_account_erasure_denials').get().n, 1);
  assert.equal(await requireIndependentAccountAccess(new D1Sqlite(older), uid, 2), 2);
  // A separately advanced pin detects an obsolete generation, unlike a
  // snapshot missing decisions within the unchanged generation.
  await rejected(requireIndependentAccountAccess(new D1Sqlite(older), uid, 3));
});

void test('independent runtime deny survives an obsolete identity-only account image and provider erasure', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'logbook-cf08-account-'));
  const app = new DatabaseSync(':memory:');
  const ledger = new DatabaseSync(':memory:');
  const wrongLedger = new DatabaseSync(':memory:');
  let restored;
  t.after(() => {
    restored?.close();
    app.close();
    ledger.close();
    wrongLedger.close();
    rmSync(dir, { recursive: true, force: true });
  });
  app.exec('PRAGMA foreign_keys=ON');
  applyCurrentD1Schema(app);
  addOwner(app, 'owner-a');
  const db = new D1Sqlite(app);
  const recovery = new D1Sqlite(ledger);
  const wrong = new D1Sqlite(wrongLedger);
  for (const [sqlite, binding] of [[ledger, recovery], [wrongLedger, wrong]]) {
    applyCurrentD1RecoverySchema(sqlite);
    await enrollIndependentOwner(binding, 'owner-a');
    await recordVerifiedInitialConsent(db, binding, 'owner-a');
    sqlite.exec("UPDATE recovery_control SET mode='open', generation=2");
  }
  const issuer = 'https://synthetic-tenant.kinde.com';
  const subject = 'kp_restore-identity-only';
  const uid = await deriveKindeOwnerId(issuer, subject);
  const now = Date.now() - 1000;
  app.prepare("INSERT INTO auth_principals VALUES (?, 'active', ?, 1)").run(uid, now);
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const codec = createKindeErasureTargetCodec({ issuer, keyId: 'synthetic', key });
  await createKindeErasureTargetWriter(codec)(db, { uid, subject, authEpoch: 1 });
  const sessionHash = 'b'.repeat(64);
  app.prepare('INSERT INTO auth_sessions (token_hash,uid,auth_epoch,csrf_hash,issued_at_ms,idle_expires_at_ms,absolute_expires_at_ms,revoked_at_ms) VALUES (?, ?, 1, ?, ?, ?, ?, NULL)')
    .run(sessionHash, uid, 'c'.repeat(64), now, now + 60_000, now + 120_000);
  const snapshot = join(dir, 'before-decision.sqlite');
  app.prepare('VACUUM INTO ?').run(snapshot);
  const intent = await recordKindeAccountErasureIntent(db, {
    uid, authEpoch: 1, sessionHash, receiptHash: '9'.repeat(64),
    authenticatedAtMs: Math.floor(now / 1000) * 1000,
  });
  assert.ok(intent);
  ledger.exec("UPDATE recovery_control SET mode='sealed', generation=3");
  await rejected(requireIndependentAccountAccess(recovery, uid));

  ledger.exec("UPDATE recovery_control SET mode='open', generation=4");
  assert.equal(await acceptKindeAccountErasure(db, recovery, intent), true);
  ledger.exec("UPDATE recovery_control SET mode='sealed', generation=5");
  assert.equal(app.prepare('SELECT status FROM auth_principals WHERE uid=?').get(uid).status, 'disabled');
  assert.equal(app.prepare('SELECT uid FROM sync_subjects WHERE uid=?').get(uid), undefined);
  await rejected(requireIndependentAccountAccess(recovery, uid));

  restored = new DatabaseSync(snapshot);
  assert.equal(restored.prepare('SELECT status FROM auth_principals WHERE uid=?').get(uid).status, 'active');
  // The old application image has no accepted decision; the independent
  // denial must still block this principal after reopening the registry.
  assert.equal(ledger.prepare('SELECT COUNT(*) AS n FROM recovery_account_erasure_denials').get().n, 1);
  ledger.exec("UPDATE recovery_control SET mode='open', generation=6");
  await rejected(requireIndependentAccountAccess(recovery, uid, 6));
  assert.equal(await requireIndependentAccountErasureDenial(recovery, intent, 6), true);

  await armIndependentAccountErasureDenial(wrong, { ...intent, receiptHash: '8'.repeat(64) });
  await rejected(requireIndependentAccountErasureDenial(wrong, intent));
  await rejected(requireIndependentAccountAccess(wrong, uid));

  // Complete the identity-only path through the real provider step with a
  // synthetic provider. Its terminal receipt and independent deny remain.
  let present = true;
  const calls = [];
  const dependencies = {
    issuer, codec, accessToken: 'synthetic.worker.token',
    async fetchImpl(request) {
      calls.push(request.method);
      if (request.method === 'DELETE') {
        assert.equal(new URL(request.url).searchParams.get('id'), subject);
        present = false;
        return Response.json({ code: 'OK', message: 'Synthetic acknowledgement' });
      }
      return Response.json({ code: 'OK', message: 'Synthetic lookup', users: present ? [{ id: subject }] : [] });
    },
  };
  assert.equal((await runKindeAccountErasureProviderStep(db, recovery, intent, dependencies)).outcome, 'progress');
  assert.equal((await runKindeAccountErasureProviderStep(db, recovery, intent, dependencies)).outcome, 'provider-acknowledged');
  assert.equal((await runKindeAccountErasureProviderStep(db, recovery, intent, dependencies)).outcome, 'complete');
  assert.deepEqual(calls, ['GET', 'DELETE', 'GET']);
  assert.equal(await requireIndependentAccountErasureDenial(recovery, intent, 6), true);
  await rejected(requireIndependentAccountAccess(recovery, uid, 6));
  assert.equal(restored.prepare('SELECT status FROM auth_principals WHERE uid=?').get(uid).status, 'active');
  assert.equal(ledger.prepare('SELECT COUNT(*) AS n FROM recovery_account_erasure_denials').get().n, 1);
});

void test('recovery operator pins isolation and additive migration set', () => {
  const config = JSON.parse(readFileSync(
    new URL('./fixtures/legacy-d1-api-config.json', import.meta.url), 'utf8'));
  assert.doesNotThrow(() => verifyLocalRecoveryTarget(config, RECOVERY_MIGRATIONS));
  assert.throws(() => verifyLocalRecoveryTarget(config, [...RECOVERY_MIGRATIONS, '0006_unknown.sql']));
  assert.throws(() => verifyLocalRecoveryTarget({
    ...config, d1_databases: [{ ...config.d1_databases[0] }, {
      ...config.d1_databases[1], database_id: config.d1_databases[0].database_id,
    }],
  }, RECOVERY_MIGRATIONS));
  const sql = readFileSync(new URL('../../cloudflare/recovery/migrations/0005_account_erasure_denials.sql', import.meta.url), 'utf8');
  assert.doesNotThrow(() => verifyRecoveryDenialUpgradeSql(sql));
  assert.throws(() => verifyRecoveryDenialUpgradeSql(sql + '\nDELETE FROM recovery_owner_fences;'), /unreviewed SQL/);
});

void test('recovery operator accepts only contiguous known migrations', () => {
  const rows = RECOVERY_MIGRATIONS.map((name, i) => ({ id: i + 1, name }));
  assert.equal(verifyRecoveryLedger(rows.slice(0, 2), 'before'), 2);
  assert.equal(verifyRecoveryLedger(rows.slice(0, 3), 'before'), 3);
  assert.equal(verifyRecoveryLedger(rows.slice(0, 4), 'before'), 4);
  assert.equal(verifyRecoveryLedger(rows, 'after'), 5);
  assert.throws(() => verifyRecoveryLedger(rows.slice(0, 2), 'after'));
  assert.throws(() => verifyRecoveryLedger([{ ...rows[0], name: 'bad.sql' }, rows[1]], 'before'));
  assert.throws(() => verifyRecoveryLedger([rows[0], rows[2]], 'before'));
});

void test('recovery operator fails closed for opened, populated or wrong-jurisdiction D1', () => {
  const metadata = { uuid: '19dad53f-0dda-4503-b161-758ac8cb7b21',
    name: 'thelogbook-cf08-fence-eu-isolated-20261116',
    jurisdiction: 'eu', read_replication: { mode: 'disabled' } };
  const ledger = RECOVERY_MIGRATIONS.slice(0, 2).map((name, i) => ({ id: i + 1, name }));
  const control = [{ mode: 'sealed', generation: 1, owners: 0, cutoffs: 0 }];
  const original = { metadata, bookmark: 'synthetic-checkpoint', ledger, control, phase: 'before' };
  assert.equal(verifyRecoverySnapshot(original).applied, 2);
  for (const change of [
    { control: [{ ...control[0], mode: 'open' }] },
    { control: [{ ...control[0], owners: 1 }] },
    { metadata: { ...metadata, jurisdiction: 'apac' } },
    { metadata: { ...metadata, uuid: 'unexpected' } },
    { bookmark: '' },
  ]) assert.throws(() => verifyRecoverySnapshot({ ...original, ...change }));
  assert.throws(() => verifyRecoverySnapshot({ ...original, phase: 'after' }));
  const upgraded = RECOVERY_MIGRATIONS.map((name, i) => ({ id: i + 1, name }));
  assert.throws(() => verifyRecoverySnapshot({ ...original, ledger: upgraded,
    control: [{ ...control[0], account_denials: 1 }] }), /existing account erasure denials/);
  const sqlite = new DatabaseSync(':memory:');
  try {
    applyCurrentD1RecoverySchema(sqlite);
    const schema = sqlite.prepare('SELECT name,type,sql FROM sqlite_master').all();
    const snapshot = { ...original, ledger: upgraded, phase: 'after', schema,
      control: [{ ...control[0], account_denials: 0 }] };
    assert.equal(verifyRecoverySnapshot(snapshot).applied, 5);
    assert.throws(() => verifyRecoverySnapshot({ ...snapshot,
      schema: schema.filter(item => item.name !== 'recovery_account_erasure_deny_no_delete'),
    }), /missing recovery schema object/);
  } finally { sqlite.close(); }
});
