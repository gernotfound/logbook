import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { applyCurrentD1Schema } from './current-d1-schema.mjs';
import { call, claim, D1SqliteAdapter, independentDatabases, owner, withFixture } from './cf02-documents-fixture.mjs';
import { runOneHealthErasureStep } from '../../cloudflare/jobs/health-erasure-worker.mjs';
import { issueVerifiedSession } from '../../cloudflare/auth/session-issuer.mjs';
import sessionGate from '../../cloudflare/auth/session-gate.mjs';

const ORIGIN = 'https://candidate.invalid';
class Statement {
  constructor(sqlite, sql, args = []) { this.sqlite = sqlite; this.sql = sql; this.args = args; }
  bind(...args) { return new Statement(this.sqlite, this.sql, args); }
  async first() { return this.sqlite.prepare(this.sql).get(...this.args) ?? null; }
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
function createOwner(sqlite, uid) {
  const acceptedAt = Date.now() - 10000;
  sqlite.prepare("INSERT INTO auth_principals(uid,status,verified_at_ms,auth_epoch) VALUES (?,'active',?,1)")
    .run(uid, acceptedAt);
  sqlite.prepare("INSERT INTO sync_subjects(uid,status,consent_revision,fence_epoch) VALUES (?,'active',1,1)")
    .run(uid);
  sqlite.prepare('INSERT INTO sync_state(uid,revision) VALUES (?,0)').run(uid);
  sqlite.prepare(`INSERT INTO health_consent_acceptances
    (uid,consent_revision,privacy_version,terms_version,accepted_at_ms,over_18_confirmed)
    VALUES (?,1,'1.3.11-draft.1','1.2.7-draft.1',?,1)`).run(uid, acceptedAt);
}
function subject(sqlite, uid) {
  const row = sqlite.prepare(`SELECT uid, status, consent_revision, fence_epoch, erased_before_revision
    FROM sync_subjects WHERE uid=?`).get(uid);
  return row && {
    uid: row.uid, status: row.status, consentRevision: row.consent_revision,
    fenceEpoch: row.fence_epoch, erasedBeforeRevision: row.erased_before_revision,
  };
}
function gateRequest(cookie) {
  return new Request('https://auth-gate.internal/__internal/authorize', {
    method: 'POST', headers: {
      origin: ORIGIN, cookie, 'x-original-method': 'POST',
      'x-original-route': '/v1/sync/control',
    },
  });
}
function gateEnv(sqlite) {
  return { DB: new D1Sqlite(sqlite), API_ORIGIN: ORIGIN,
    CONSENT_PRIVACY_VERSION: '1.3.11-draft.1', CONSENT_TERMS_VERSION: '1.2.7-draft.1',
    API_RATE_LIMITER: { limit: async () => ({ success: true }) } };
}

void test('an obsolete application image resurrects consent if the independent guard is absent', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'logbook-cf08-'));
  const sourcePath = join(dir, 'source.sqlite');
  const oldPath = join(dir, 'before-erasure.sqlite');
  const restoredPath = join(dir, 'restored.sqlite');
  let sqlite;
  let restored;
  try {
    sqlite = new DatabaseSync(sourcePath);
    sqlite.exec('PRAGMA foreign_keys=ON');
    applyCurrentD1Schema(sqlite);
    createOwner(sqlite, 'owner-a');
    createOwner(sqlite, 'owner-b');
    const issued = await issueVerifiedSession(new D1Sqlite(sqlite), 'owner-a');
    const cookie = issued.setCookies.map(x => x.split(';')[0]).join('; ');
    assert.equal((await sessionGate.fetch(gateRequest(cookie), gateEnv(sqlite))).status, 200);
    sqlite.close();
    sqlite = undefined;
    copyFileSync(sourcePath, oldPath);

    sqlite = new DatabaseSync(sourcePath);
    sqlite.exec('PRAGMA foreign_keys=ON');
    sqlite.prepare(`INSERT INTO health_erasure_jobs
      (uid,consent_revision,fence_epoch,requested_at_ms) VALUES (?,1,1,?)`)
      .run('owner-a', Date.now());
    assert.equal(subject(sqlite, 'owner-a').status, 'withdrawn');
    assert.equal((await runOneHealthErasureStep(new D1Sqlite(sqlite))).outcome, 'awaiting-keys');
    sqlite.prepare(`UPDATE health_erasure_jobs SET lease_until_ms=?
      WHERE uid=? AND status='processing'`).run(Date.now() - 1000, 'owner-a');
    assert.deepEqual(await runOneHealthErasureStep(new D1Sqlite(sqlite)),
      { outcome: 'complete', keyDisposition: 'never-issued' });
    const finalFloor = subject(sqlite, 'owner-a');
    assert.equal(finalFloor.consentRevision, 2);
    assert.equal(finalFloor.erasedBeforeRevision, 2);
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM health_erasure_finalizations').get().n, 1);
    assert.equal((await sessionGate.fetch(gateRequest(cookie), gateEnv(sqlite))).status, 401);

    sqlite.close();
    sqlite = undefined;

    // A destructive Time Travel restore reproduces an older full DB image.
    // SQLite copy here is a synthetic model, not a D1 provider restore.
    copyFileSync(oldPath, restoredPath);
    restored = new DatabaseSync(restoredPath);
    restored.exec('PRAGMA foreign_keys=ON');
    assert.equal(subject(restored, 'owner-a').status, 'active');
    assert.equal(subject(restored, 'owner-a').erasedBeforeRevision, 0);
    assert.equal(restored.prepare('SELECT count(*) AS n FROM health_erasure_finalizations').get().n, 0);
    // The same old valid session and consent now pass the actual gate.
    assert.equal((await sessionGate.fetch(gateRequest(cookie), gateEnv(restored))).status, 200);

  } finally {
    restored?.close();
    sqlite?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

void test('REST-2: a cancelled CAS becomes executable after physical app-D1 rollback without a renewed independent generation', () =>
  withFixture(async (db, _other, recovery) => {
    const dir = mkdtempSync(join(tmpdir(), 'logbook-cf08-cas-rollback-'));
    const snapshot = join(dir, 'before-cancel.sqlite');
    let restored;
    try {
      // Model D1 Time Travel with a byte-exact SQLite snapshot, not an UPDATE
      // that the current monotonic SQL trigger would rightly reject.
      db.sqlite.prepare('VACUUM INTO ?').run(snapshot);
      const original = claim('cancel-rollback-original-0001', 0, 'late-restore-device');
      assert.deepEqual(await call(db, 'replica/cancel', original), {
        status: 200, body: { outcome: 'not-committed', currentRevision: 1 },
      });
      assert.equal((await call(db, 'replica/claim', original)).status, 409);
      assert.equal(db.sqlite.prepare('SELECT revision FROM sync_state WHERE uid=?').get(owner).revision, 1);
      assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM sync_replica_mutations WHERE uid=?')
        .get(owner).n, 0);

      restored = new D1SqliteAdapter(snapshot);
      independentDatabases.set(restored, recovery);
      assert.deepEqual(await call(restored, 'replica/status', original), {
        status: 200, body: { outcome: 'inconclusive', currentRevision: 0 },
      });
      // With the external owner floor still active and the generation unchanged,
      // the original CAS can commit again. Historical D1 rollback is therefore
      // unsupported; the runtime floor is not evidence of full data continuity.
      const late = await call(restored, 'replica/claim', original);
      assert.equal(late.status, 200);
      assert.equal(late.body.replayed, false);
      assert.equal(late.body.revision, 1);
      assert.equal(restored.sqlite.prepare('SELECT COUNT(*) AS n FROM sync_replica_mutations WHERE mutation_id=?')
        .get(original.mutationId).n, 1);
      assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM sync_replica_mutations WHERE mutation_id=?')
        .get(original.mutationId).n, 0);
    } finally {
      if (restored) {
        independentDatabases.delete(restored);
        restored.close();
      }
      rmSync(dir, { recursive: true, force: true });
    }
  }));
