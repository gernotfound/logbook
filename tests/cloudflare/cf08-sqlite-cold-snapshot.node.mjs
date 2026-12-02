import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { withFixture } from './cf02-documents-fixture.mjs';
import { inspectOfflineRecoverySqlitePair } from '../../scripts/check-cloudflare-recovery-sqlite-snapshot.mjs';

void test('REST-4: cold SQLite copy checks full schema, data integrity and external sealed generation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'logbook-cf08-sqlite-'));
  const applicationPath = join(dir, 'application.sqlite');
  const recoveryPath = join(dir, 'recovery.sqlite');
  try {
    await withFixture(async (app, _other, recovery) => {
      recovery.sqlite.exec("UPDATE recovery_control SET mode='sealed', generation=3");
      app.sqlite.prepare('VACUUM INTO ?').run(applicationPath);
      recovery.sqlite.prepare('VACUUM INTO ?').run(recoveryPath);
      const opts = { applicationPath, recoveryPath, expectedGeneration: '3' };
      const physical = inspectOfflineRecoverySqlitePair(opts);
      assert.equal(physical.result, 'offline-sqlite-physical-and-schema-integrity-only');
      assert.equal(physical.operationalReadiness, 'not-attested');
      assert.equal(physical.recoveryGeneration, '3');
      assert.ok(physical.applicationSchemaObjects >= 25);
      assert.ok(physical.recoverySchemaObjects >= 10);
      assert.ok(physical.limitations.includes('post-bookmark-writes-and-replay'));

      // Independent oracle: a later identity-only principal is real in the
      // source, but absent from the valid old snapshot. Structural success MUST
      // not become a positive verdict on historical/owner completeness.
      const laterUid = 'k_' + 'z'.repeat(43);
      app.sqlite.prepare("INSERT INTO auth_principals (uid,status,verified_at_ms,auth_epoch) VALUES (?,'active',?,1)")
        .run(laterUid, Date.now());
      const cold = new DatabaseSync(applicationPath, { readOnly: true });
      try {
        assert.equal(cold.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 1);
        assert.equal(app.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 2);
      } finally { cold.close(); }
      assert.equal(inspectOfflineRecoverySqlitePair(opts).operationalReadiness, 'not-attested');

      for (const invalid of [
        { ...opts, expectedGeneration: '2' },
        { ...opts, expectedGeneration: '03' },
        { ...opts, expectedGeneration: 3 },
        { ...opts, expectedGeneration: undefined },
        { ...opts, applicationPath: recoveryPath, recoveryPath: applicationPath },
        { ...opts, recoveryPath: applicationPath },
      ]) assert.throws(() => inspectOfflineRecoverySqlitePair(invalid));

      const openedRecovery = new DatabaseSync(recoveryPath);
      try {
        openedRecovery.exec("UPDATE recovery_control SET mode='open',generation=4");
      } finally { openedRecovery.close(); }
      assert.throws(() => inspectOfflineRecoverySqlitePair({ ...opts, expectedGeneration: '4' }),
        /sealed/);
      const resealed = new DatabaseSync(recoveryPath);
      try {
        resealed.exec("UPDATE recovery_control SET mode='sealed',generation=5");
      } finally { resealed.close(); }
      assert.equal(inspectOfflineRecoverySqlitePair({ ...opts, expectedGeneration: '5' }).recoveryGeneration, '5');

      const modifiedApp = join(dir, 'extra-schema.sqlite');
      copyFileSync(applicationPath, modifiedApp);
      const extra = new DatabaseSync(modifiedApp);
      try { extra.exec('CREATE TABLE unapproved_restore_artifact (unsafe TEXT)'); }
      finally { extra.close(); }
      assert.throws(() => inspectOfflineRecoverySqlitePair({
        ...opts, applicationPath: modifiedApp, expectedGeneration: '5',
      }), /schema differs/);

      const wildcardHiding = join(dir, 'sqlite-like-wildcard.sqlite');
      copyFileSync(applicationPath, wildcardHiding);
      const unexpected = new DatabaseSync(wildcardHiding);
      try { unexpected.exec('CREATE TABLE sqliteXshadow (hidden INTEGER)'); }
      finally { unexpected.close(); }
      // A LIKE 'sqlite_%' filter would incorrectly hide this user table.
      assert.throws(() => inspectOfflineRecoverySqlitePair({
        ...opts, applicationPath: wildcardHiding, expectedGeneration: '5',
      }), /schema differs/);

      const brokenFk = join(dir, 'dangling-foreign-key.sqlite');
      copyFileSync(applicationPath, brokenFk);
      const dangling = new DatabaseSync(brokenFk);
      try {
        dangling.exec('PRAGMA foreign_keys=OFF');
        dangling.prepare("INSERT INTO sync_state(uid,revision) VALUES ('orphan-after-rollback',0)").run();
      } finally { dangling.close(); }
      assert.throws(() => inspectOfflineRecoverySqlitePair({
        ...opts, applicationPath: brokenFk, expectedGeneration: '5',
      }), /foreign key integrity/);

      const damaged = join(dir, 'damaged.sqlite');
      const original = readFileSync(applicationPath);
      const corrupted = Buffer.from(original);
      corrupted[0] = 0;
      writeFileSync(damaged, corrupted);
      assert.throws(() => inspectOfflineRecoverySqlitePair({
        ...opts, applicationPath: damaged, expectedGeneration: '5',
      }));

      const cli = fileURLToPath(new URL('../../scripts/check-cloudflare-recovery-sqlite-snapshot.mjs', import.meta.url));
      const allowed = spawnSync(process.execPath, [cli, applicationPath, recoveryPath], {
        env: { LOGBOOK_EXPECTED_RECOVERY_GENERATION: '5' }, encoding: 'utf8', timeout: 10000,
      });
      assert.equal(allowed.status, 0, allowed.stderr);
      assert.equal(JSON.parse(allowed.stdout).operationalReadiness, 'not-attested');
      const denied = spawnSync(process.execPath, [cli, applicationPath, recoveryPath], {
        env: {}, encoding: 'utf8', timeout: 10000,
      });
      assert.equal(denied.status, 1);
      assert.match(denied.stderr, /STOP; no restore authorized/);
      assert.doesNotMatch(denied.stderr, /application\.sqlite|recovery\.sqlite/);
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
