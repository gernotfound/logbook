import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { D1_SCHEMA_OBJECTS_SQL, loadExpectedD1Schema } from './cloudflare-d1-baseline-schema.mjs';

// Offline only: the caller owns authenticated, quiescent, disposable copies.
// No provider API, CLI entrypoint or authority to reopen Recovery.
export function invalidateOfflineRestoredCredentials(app, recovery, expectedGeneration) {
  assert.ok(app instanceof DatabaseSync && recovery instanceof DatabaseSync && app !== recovery,
    'distinct local SQLite connections required');
  assert.ok(Number.isSafeInteger(expectedGeneration) && expectedGeneration >= 1,
    'expected sealed generation required');
  const appSchema = loadExpectedD1Schema('api/migrations/').schema;
  const recoverySchema = loadExpectedD1Schema('recovery/migrations/').schema;
  const assertSealed = () => {
    const rows = recovery.prepare('SELECT singleton, mode, generation FROM recovery_control').all();
    assert.equal(rows.length, 1, 'Recovery singleton required');
    assert.equal(rows[0].singleton, 1);
    assert.equal(rows[0].mode, 'sealed', 'Recovery must be sealed');
    assert.equal(rows[0].generation, expectedGeneration, 'Recovery generation changed');
  };
  // Hold the local Recovery writer lock through the application transaction.
  // This is not a distributed lock and cannot certify remote quiescence.
  recovery.exec('BEGIN IMMEDIATE');
  try {
    assert.deepEqual(recovery.prepare(D1_SCHEMA_OBJECTS_SQL).all(), recoverySchema,
      'unexpected Recovery schema');
    assertSealed();
    app.exec('BEGIN IMMEDIATE');
    try {
      assert.deepEqual(app.prepare(D1_SCHEMA_OBJECTS_SQL).all(), appSchema,
        'unexpected application schema');
      const now = Date.now();
      assert.ok(Number.isSafeInteger(now) && now > 0, 'invalid local clock');
      // Preserve hashes, guest admission witnesses and previous revocations.
      // Even future-dated historical sessions must be invalidated.
      const sessions = app.prepare('UPDATE auth_sessions SET revoked_at_ms=MAX(issued_at_ms, ?) WHERE revoked_at_ms IS NULL').run(now).changes;
      const loginAttempts = app.prepare('DELETE FROM auth_oauth_attempts').run().changes;
      const deletionAttempts = app.prepare('DELETE FROM kinde_deletion_oauth_attempts').run().changes;
      const pending = app.prepare('SELECT (SELECT COUNT(*) FROM auth_sessions WHERE revoked_at_ms IS NULL) AS sessions, (SELECT COUNT(*) FROM auth_oauth_attempts) AS loginAttempts, (SELECT COUNT(*) FROM kinde_deletion_oauth_attempts) AS deletionAttempts').get();
      assert.equal(pending.sessions, 0);
      assert.equal(pending.loginAttempts, 0);
      assert.equal(pending.deletionAttempts, 0);
      assertSealed();
      app.exec('COMMIT');
      return { result: 'offline-historical-credentials-invalidated-only', operationalReadiness: 'not-attested',
        sessions, loginAttempts, deletionAttempts };
    } catch (error) {
      app.exec('ROLLBACK');
      throw error;
    }
  } finally {
    recovery.exec('ROLLBACK');
  }
}
