import assert from 'node:assert/strict';
import { copyFileSync, linkSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { open as openFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { withFixture } from './cf02-documents-fixture.mjs';
import {
  inspectRecoveryArchive, requireOpenArchivePathIdentity,
  verifyRecoveryArchiveAttestation,
} from '../../scripts/verify-cloudflare-recovery-archive-integrity.mjs';
import { APP_DB_ID, makeEvidence } from './recovery-archive-fixture.mjs';

void test('REST-4: signed archive pathname swap is rejected even when its open descriptor stays stable', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'logbook-archive-rename-'));
  const name = join(dir, 'archive.enc');
  const moved = join(dir, 'opened-original.enc');
  const replacement = join(dir, 'replacement.enc');
  writeFileSync(name, 'signed-original');
  writeFileSync(replacement, 'other-file-content');
  try {
    const descriptor = await openFile(name, 'r');
    try {
      await requireOpenArchivePathIdentity(descriptor, name);
      const before = await descriptor.stat({ bigint: true });
      renameSync(name, moved);
      renameSync(replacement, name);
      const after = await descriptor.stat({ bigint: true });
      assert.equal(after.ino, before.ino, 'open descriptor still sees original inode');
      assert.equal(after.mtimeNs, before.mtimeNs, 'original descriptor metadata unchanged');
      await assert.rejects(requireOpenArchivePathIdentity(descriptor, name),
        /pathname changed/, 'a renamed archive must not retain an outdated positive verdict');
      unlinkSync(name);
      await assert.rejects(requireOpenArchivePathIdentity(descriptor, name),
        /ENOENT/, 'a removed archive path must not retain an outdated positive verdict');
    } finally { await descriptor.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

void test('REST-4: paired synthetic D1 snapshots can be independently verified and cold-opened', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'logbook-archive-'));
  const appPath = join(dir, 'app.sqlite');
  const recPath = join(dir, 'recovery.sqlite');
  try {
    await withFixture(async (app, _other, recovery) => {
      app.sqlite.prepare('VACUUM INTO ?').run(appPath);
      recovery.sqlite.prepare('VACUUM INTO ?').run(recPath);
      const signed = makeEvidence(appPath, recPath, '5');
      const check = await inspectRecoveryArchive(signed);
      assert.equal(check.result, 'signed-archive-bytes-match-only');
      assert.equal(check.operationalReadiness, 'not-attested');
      assert.equal(check.checkpointSequence, '5');
      const coldApp = new DatabaseSync(appPath);
      const coldRecovery = new DatabaseSync(recPath);
      try {
        assert.equal(coldApp.prepare('SELECT COUNT(*) AS n FROM sync_subjects').get().n, 1);
        assert.equal(coldApp.prepare('SELECT COUNT(*) AS n FROM cloud_account_keys').get().n, 1);
        assert.equal(coldRecovery.prepare('SELECT mode FROM recovery_control WHERE singleton=1').get().mode, 'open');
        assert.equal(coldRecovery.prepare('SELECT COUNT(*) AS n FROM recovery_owner_fences').get().n, 1);
      } finally { coldRecovery.close(); coldApp.close(); }

      const other = makeEvidence(appPath, recPath, '5');
      const scenarios = [
        { ...signed, trustedSpkiBase64: other.trustedSpkiBase64 },
        { ...signed, minimumCheckpointSequence: '6' },
        { ...signed, expectedGeneration: '1' },
        { ...signed, appArchivePath: recPath, recoveryArchivePath: appPath },
        { ...signed, appArchivePath: appPath, recoveryArchivePath: appPath },
        { ...signed, attestation: { ...signed.attestation, recoveryDatabaseId: APP_DB_ID } },
        { ...signed, attestation: { ...signed.attestation, checkpointSequence: '05' } },
        { ...signed, attestation: { ...signed.attestation, unknown: true } },
        { ...signed, attestation: { ...signed.attestation, recoveryGeneration: '3' } },
        { ...signed, attestation: { ...signed.attestation, app: {
          ...signed.attestation.app, bytes: signed.attestation.app.bytes - 1,
        } } },
        { ...signed, attestation: { ...signed.attestation, signatureBase64: 'abcd' } },
      ];
      for (const scenario of scenarios) {
        await assert.rejects(inspectRecoveryArchive(scenario),
          undefined, 'invalid or replayed evidence must be blocked');
      }
      assert.equal(verifyRecoveryArchiveAttestation(signed).checkpointSequence, '5');

      const before = readFileSync(recPath);
      const altered = Buffer.from(before);
      altered[altered.length - 1] ^= 1;
      writeFileSync(recPath, altered);
      await assert.rejects(inspectRecoveryArchive(signed), /checksum mismatch/);
      writeFileSync(recPath, before);
      assert.equal((await inspectRecoveryArchive(signed)).result,
        'signed-archive-bytes-match-only');

      const appLink = join(dir, 'app-symlink.sqlite');
      const recoveryLink = join(dir, 'recovery-symlink.sqlite');
      symlinkSync(appPath, appLink);
      symlinkSync(recPath, recoveryLink);
      await assert.rejects(inspectRecoveryArchive({ ...signed, appArchivePath: appLink }), /ELOOP/);
      await assert.rejects(inspectRecoveryArchive({ ...signed, recoveryArchivePath: recoveryLink }), /ELOOP/);

      const appHardlink = join(dir, 'app-hardlink.sqlite');
      linkSync(appPath, appHardlink);
      try {
        await assert.rejects(inspectRecoveryArchive({
          ...signed, appArchivePath: appHardlink,
        }), /unaliased regular file/, 'distinct file names can alias the same app backup');
      } finally { unlinkSync(appHardlink); }
      const recoveryHardlink = join(dir, 'recovery-hardlink.sqlite');
      linkSync(recPath, recoveryHardlink);
      try {
        await assert.rejects(inspectRecoveryArchive({
          ...signed, recoveryArchivePath: recoveryHardlink,
        }), /unaliased regular file/, 'distinct file names can alias the same Recovery backup');
      } finally { unlinkSync(recoveryHardlink); }
      // A correctly signed manifest cannot make a duplicated application
      // archive into a Recovery archive, even with separate physical inodes.
      const duplicateApp = join(dir, 'recovery-actually-app.sqlite');
      copyFileSync(appPath, duplicateApp);
      const signedDuplicate = makeEvidence(appPath, duplicateApp, '5');
      assert.equal(verifyRecoveryArchiveAttestation(signedDuplicate).checkpointSequence, '5');
      await assert.rejects(inspectRecoveryArchive(signedDuplicate),
        /different archive contents/);

      const manifestPath = join(dir, 'signed-manifest.json');
      writeFileSync(manifestPath, JSON.stringify(signed.attestation));
      const cli = fileURLToPath(new URL(
        '../../scripts/verify-cloudflare-recovery-archive-integrity.mjs', import.meta.url,
      ));
      const env = {
        LOGBOOK_RECOVERY_ARCHIVE_TRUSTED_SPKI: signed.trustedSpkiBase64,
        LOGBOOK_EXPECTED_RECOVERY_GENERATION: '2',
        LOGBOOK_RECOVERY_ARCHIVE_MINIMUM_SEQUENCE: '5',
      };
      const ok = spawnSync(process.execPath, [cli, manifestPath, appPath, recPath], {
        env, encoding: 'utf8', timeout: 5000,
      });
      assert.equal(ok.status, 0, ok.stderr);
      assert.equal(JSON.parse(ok.stdout).operationalReadiness, 'not-attested');
      const manifestLink = join(dir, 'manifest-symlink.json');
      symlinkSync(manifestPath, manifestLink);
      const refusedLink = spawnSync(process.execPath, [cli, manifestLink, appPath, recPath], {
        env, encoding: 'utf8', timeout: 5000,
      });
      assert.equal(refusedLink.status, 1);
      assert.match(refusedLink.stderr, /STOP; no restore authorized/);
      const blocked = spawnSync(process.execPath, [cli, manifestPath, appPath, recPath], {
        env: { ...env, LOGBOOK_RECOVERY_ARCHIVE_MINIMUM_SEQUENCE: '6' },
        encoding: 'utf8', timeout: 5000,
      });
      assert.equal(blocked.status, 1);
      assert.match(blocked.stderr, /STOP; no restore authorized/);
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
