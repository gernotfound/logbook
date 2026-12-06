import assert from 'node:assert/strict';
import { copyFileSync, existsSync, linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { withFixture, attempt, call, owner } from './cf02-documents-fixture.mjs';
import { inspectOfflineRecoverySqlitePair } from '../../scripts/check-cloudflare-recovery-sqlite-snapshot.mjs';
import { compareOfflineRecoverySqliteContinuity } from '../../scripts/check-cloudflare-recovery-sqlite-continuity.mjs';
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
      assert.equal(appMigrations, 23);
      assert.equal(recoveryMigrations, 5);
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
      try { missing.exec('DELETE FROM d1_migrations WHERE id = 23'); }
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


void test('REST-1: full offline D1 contents reject post-bookmark drift even with unchanged counts and revision', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'logbook-cf08-continuity-'));
  const checkpointApplicationPath = join(dir, 'checkpoint-app.sqlite');
  const checkpointRecoveryPath = join(dir, 'checkpoint-recovery.sqlite');
  const currentApplicationPath = join(dir, 'current-app.sqlite');
  const currentRecoveryPath = join(dir, 'current-recovery.sqlite');
  try {
    await withFixture(async (app, _other, recovery) => {
      const committed = await call(app, 'commit', attempt('batch000000008903', 1, 0,
        ['nutrition_months/2026-12']));
      assert.equal(committed.status, 200);
      recovery.sqlite.exec("UPDATE recovery_control SET mode='sealed',generation=3");
      addRealD1ProviderMetadata(app.sqlite, '../../cloudflare/api/migrations/');
      addRealD1ProviderMetadata(recovery.sqlite, '../../cloudflare/recovery/migrations/');

      for (const path of [checkpointApplicationPath, currentApplicationPath]) {
        app.sqlite.prepare('VACUUM INTO ?').run(path);
      }
      for (const path of [checkpointRecoveryPath, currentRecoveryPath]) {
        recovery.sqlite.prepare('VACUUM INTO ?').run(path);
      }
      const input = {
        checkpointApplicationPath, checkpointRecoveryPath,
        currentApplicationPath, currentRecoveryPath, expectedGeneration: '3',
      };
      const unchanged = compareOfflineRecoverySqliteContinuity(input);
      assert.equal(unchanged.result, 'offline-two-pair-content-equivalence-only');
      assert.equal(unchanged.operationalReadiness, 'not-attested');
      assert.ok(unchanged.limitations.includes('verified-all-writer-quiescence-and-in-flight-operations'));

      const current = new DatabaseSync(currentApplicationPath);
      try {
        const before = current.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n;
        const rev = current.prepare('SELECT revision FROM sync_state WHERE uid=?').get(owner).revision;
        const documents = current.prepare('SELECT COUNT(*) AS n FROM sync_documents').get().n;
        const receipts = current.prepare('SELECT COUNT(*) AS n FROM sync_receipts').get().n;
        current.prepare('UPDATE auth_sessions SET revoked_at_ms=issued_at_ms WHERE uid=?').run(owner);
        assert.equal(current.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, before);
        assert.equal(current.prepare('SELECT revision FROM sync_state WHERE uid=?').get(owner).revision, rev);
        assert.equal(current.prepare('SELECT COUNT(*) AS n FROM sync_documents').get().n, documents);
        assert.equal(current.prepare('SELECT COUNT(*) AS n FROM sync_receipts').get().n, receipts);
      } finally { current.close(); }
      assert.throws(() => compareOfflineRecoverySqliteContinuity(input),
        /application D1 contents differ/);

      // A matched count, schema and receipt are insufficient if ciphertext
      // changes: this is a local corruption fixture, not an authorized writer.
      copyFileSync(checkpointApplicationPath, currentApplicationPath);
      const altered = new DatabaseSync(currentApplicationPath);
      try {
        const row = altered.prepare('SELECT envelope_json FROM sync_documents WHERE uid=?').get(owner);
        assert.ok(row);
        const tampered = row.envelope_json.replace('"ciphertext":"', '"ciphertext":"x');
        assert.notEqual(tampered, row.envelope_json);
        altered.prepare('UPDATE sync_documents SET envelope_json=? WHERE uid=?')
          .run(tampered, owner);
      } finally { altered.close(); }
      assert.throws(() => compareOfflineRecoverySqliteContinuity(input),
        /application D1 contents differ/);

      copyFileSync(checkpointApplicationPath, currentApplicationPath);
      const provider = new DatabaseSync(currentApplicationPath);
      try {
        provider.prepare('INSERT INTO _cf_KV(key,value) VALUES (?,?)')
          .run('synthetic-provider-state', Buffer.from('synthetic'));
      } finally { provider.close(); }
      assert.throws(() => compareOfflineRecoverySqliteContinuity(input),
        /application D1 contents differ/);

      copyFileSync(checkpointApplicationPath, currentApplicationPath);
      const recoveryProvider = new DatabaseSync(currentRecoveryPath);
      try {
        recoveryProvider.prepare('INSERT INTO _cf_KV(key,value) VALUES (?,?)')
          .run('synthetic-recovery-state', Buffer.from('synthetic'));
      } finally { recoveryProvider.close(); }
      assert.throws(() => compareOfflineRecoverySqliteContinuity(input),
        /Recovery D1 contents differ/);

      copyFileSync(checkpointRecoveryPath, currentRecoveryPath);
      // Invalid UTF-8 TEXT 0x80 and 0x81 both decode to U+FFFD in node:sqlite.
      // The offline equality check must compare raw SQLite bytes, not JS strings.
      copyFileSync(checkpointApplicationPath, currentApplicationPath);
      const invalidBefore = join(dir, 'invalid-text-before.sqlite');
      const invalidAfter = join(dir, 'invalid-text-after.sqlite');
      copyFileSync(checkpointApplicationPath, invalidBefore);
      copyFileSync(checkpointApplicationPath, invalidAfter);
      for (const path of [invalidBefore, invalidAfter]) {
        const image = new DatabaseSync(path);
        try {
          image.exec("INSERT INTO _cf_KV(key,value) VALUES(CAST(x'80' AS TEXT),x'FF')");
        } finally { image.close(); }
      }
      const invalidCurrent = new DatabaseSync(invalidAfter);
      try {
        invalidCurrent.exec("UPDATE _cf_KV SET key=CAST(x'81' AS TEXT)");
      } finally { invalidCurrent.close(); }
      const decoded = [invalidBefore, invalidAfter].map(path => {
        const image = new DatabaseSync(path, { readOnly: true });
        try { return image.prepare('SELECT key FROM _cf_KV').get().key; }
        finally { image.close(); }
      });
      assert.equal(decoded[0], decoded[1]);
      assert.throws(() => compareOfflineRecoverySqliteContinuity({
        ...input, checkpointApplicationPath: invalidBefore,
        currentApplicationPath: invalidAfter,
      }), /application D1 contents differ/);

      assert.throws(() => compareOfflineRecoverySqliteContinuity({
        ...input, currentApplicationPath: checkpointApplicationPath,
      }), /four distinct offline images/);
      assert.throws(() => compareOfflineRecoverySqliteContinuity({
        ...input, expectedGeneration: '2',
      }), /generation/);

      // Both inspectors must reject identical unsafe file inputs, before
      // trusting schema or content equality.
      const physicalInput = { applicationPath: currentApplicationPath,
        recoveryPath: currentRecoveryPath, expectedGeneration: '3' };
      for (const suffix of ['-wal', '-shm', '-journal']) {
        const sidecar = currentApplicationPath + suffix;
        writeFileSync(sidecar, Buffer.from('synthetic-sidecar'));
        try {
          assert.throws(() => inspectOfflineRecoverySqlitePair(physicalInput), /sidecar/);
          assert.throws(() => compareOfflineRecoverySqliteContinuity(input), /sidecar/);
        } finally { rmSync(sidecar, { force: true }); }
      }
      const alias = join(dir, 'aliased-application.sqlite');
      linkSync(currentApplicationPath, alias);
      try {
        assert.throws(() => inspectOfflineRecoverySqlitePair(physicalInput), /regular unlinked/);
        assert.throws(() => compareOfflineRecoverySqliteContinuity(input), /regular unlinked/);
      } finally { rmSync(alias, { force: true }); }
      symlinkSync(currentApplicationPath, alias);
      try {
        assert.throws(() => inspectOfflineRecoverySqlitePair({
          ...physicalInput, applicationPath: alias,
        }), /regular unlinked/);
        assert.throws(() => compareOfflineRecoverySqliteContinuity({
          ...input, currentApplicationPath: alias,
        }), /regular unlinked/);
      } finally { rmSync(alias, { force: true }); }
      assert.equal(compareOfflineRecoverySqliteContinuity(input).operationalReadiness, 'not-attested');

      const cli = fileURLToPath(new URL(
        '../../scripts/check-cloudflare-recovery-sqlite-continuity.mjs', import.meta.url,
      ));
      const paths = [checkpointApplicationPath, checkpointRecoveryPath,
        currentApplicationPath, currentRecoveryPath];
      const accepted = spawnSync(process.execPath, [cli, ...paths], {
        env: { ...process.env, LOGBOOK_EXPECTED_RECOVERY_GENERATION: '3' },
        encoding: 'utf8', timeout: 10000,
      });
      assert.equal(accepted.status, 0, accepted.stderr);
      assert.equal(JSON.parse(accepted.stdout).operationalReadiness, 'not-attested');
      const denied = spawnSync(process.execPath, [cli, ...paths], {
        env: { ...process.env, LOGBOOK_EXPECTED_RECOVERY_GENERATION: '' },
        encoding: 'utf8', timeout: 10000,
      });
      assert.equal(denied.status, 1);
      assert.match(denied.stderr, /STOP; no restore authorized/);
      assert.doesNotMatch(denied.stderr, /checkpoint-app|current-app|synthetic/);
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
