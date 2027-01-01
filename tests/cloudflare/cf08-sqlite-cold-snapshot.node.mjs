import assert from 'node:assert/strict';
import { copyFileSync, existsSync, linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { withFixture } from './cf02-documents-fixture.mjs';
import { inspectOfflineRecoverySqlitePair } from '../../scripts/check-cloudflare-recovery-sqlite-snapshot.mjs';
import { addRealD1ProviderMetadata } from './current-d1-schema.mjs';

void test('REST-4: cold SQLite copy checks full schema, data integrity and external sealed generation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'logbook-cf08-sqlite-'));
  const applicationPath = join(dir, 'application.sqlite');
  const recoveryPath = join(dir, 'recovery.sqlite');
  try {
    await withFixture(async (app, _other, recovery) => {
      recovery.sqlite.exec("UPDATE recovery_control SET mode='sealed', generation=3");
      const appMigrations = addRealD1ProviderMetadata(app.sqlite, '../../cloudflare/api/migrations/');
      const recoveryMigrations = addRealD1ProviderMetadata(recovery.sqlite, '../../cloudflare/recovery/migrations/');
      // The cold inspector compares the ledger to the complete local manifest.
      assert.equal(appMigrations, 33);
      assert.equal(recoveryMigrations, 6);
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

      // An active WAL is not a cold single-file image: a read-only SQLite
      // connection can see its committed writes even when the main file has
      // not changed. The inspector must refuse rather than certify it.
      const walCopy = join(dir, 'active-writer.sqlite');
      copyFileSync(applicationPath, walCopy);
      const writer = new DatabaseSync(walCopy);
      try {
        assert.equal(writer.prepare('PRAGMA journal_mode=WAL').get().journal_mode, 'wal');
        writer.exec('PRAGMA wal_autocheckpoint=0');
        const prior = writer.prepare('SELECT uid, auth_epoch FROM auth_principals LIMIT 1').get();
        assert.ok(prior && Number.isSafeInteger(prior.auth_epoch));
        writer.prepare('UPDATE auth_principals SET auth_epoch=? WHERE uid=?')
          .run(prior.auth_epoch + 1, prior.uid);
        assert.equal(existsSync(walCopy + '-wal'), true);
        const readonly = new DatabaseSync(walCopy, { readOnly: true });
        try {
          assert.equal(readonly.prepare('SELECT auth_epoch FROM auth_principals WHERE uid=?')
            .get(prior.uid).auth_epoch, prior.auth_epoch + 1);
        } finally { readonly.close(); }
        assert.throws(() => inspectOfflineRecoverySqlitePair({
          ...opts, applicationPath: walCopy,
        }), /sidecar/);
      } finally { writer.close(); }

      // Even orphaned rollback/shm files make the source ambiguous. Validate
      // both database inputs; the check must not open either file first.
      for (const suffix of ['-shm', '-journal']) {
        const sidecarCopy = join(dir, 'stray-' + suffix.slice(1) + '.sqlite');
        copyFileSync(recoveryPath, sidecarCopy);
        writeFileSync(sidecarCopy + suffix, Buffer.from('not-a-cold-copy'));
        assert.throws(() => inspectOfflineRecoverySqlitePair({
          ...opts, recoveryPath: sidecarCopy,
        }), /sidecar/);
      }

      for (const [key, file] of [['applicationPath', applicationPath], ['recoveryPath', recoveryPath]]) {
        const alias = join(dir, 'aliased-' + key + '.sqlite');
        linkSync(file, alias);
        try {
          assert.throws(() => inspectOfflineRecoverySqlitePair(opts), /regular unlinked/);
        } finally { rmSync(alias, { force: true }); }
        symlinkSync(file, alias);
        try {
          assert.throws(() => inspectOfflineRecoverySqlitePair({
            ...opts, [key]: alias,
          }), /regular unlinked/);
        } finally { rmSync(alias, { force: true }); }
      }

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

      const absentMigration = join(dir, 'missing-migration.sqlite');
      copyFileSync(applicationPath, absentMigration);
      const missing = new DatabaseSync(absentMigration);
      try { missing.prepare('DELETE FROM d1_migrations WHERE id = ?').run(appMigrations); }
      finally { missing.close(); }
      assert.throws(() => inspectOfflineRecoverySqlitePair({
        ...opts, applicationPath: absentMigration, expectedGeneration: '5',
      }), /migration ledger differs/);

      const alteredProvider = join(dir, 'altered-provider-metadata.sqlite');
      copyFileSync(recoveryPath, alteredProvider);
      const extraProvider = new DatabaseSync(alteredProvider);
      try { extraProvider.exec('ALTER TABLE _cf_KV ADD COLUMN unexpected TEXT'); }
      finally { extraProvider.close(); }
      assert.throws(() => inspectOfflineRecoverySqlitePair({
        ...opts, recoveryPath: alteredProvider, expectedGeneration: '5',
      }), /provider schema missing or unexpected/);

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
