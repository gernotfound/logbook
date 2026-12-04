import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { copyFileSync, linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { withFixture } from './cf02-documents-fixture.mjs';
import {
  inspectRecoveryArchive, recoveryArchiveMessage, verifyRecoveryArchiveAttestation,
} from '../../scripts/verify-cloudflare-recovery-archive-integrity.mjs';

const APP_DB_ID = '347ead53-e44d-4507-8c8f-94d1d3bf1fd5';
const RECOVERY_DB_ID = 'b06447f8-47f2-476e-9772-332af43f1c29';
function hashBuffer(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}
function oracleMessage(archive) {
  return Buffer.from('TheLogBook:CF08:archive-integrity:v1'
    + '\n' + APP_DB_ID + '\n' + RECOVERY_DB_ID
    + '\n' + archive.recoveryGeneration + '\n' + archive.checkpointSequence
    + '\n' + archive.app.sha256 + '\n' + archive.app.bytes
    + '\n' + archive.recovery.sha256 + '\n' + archive.recovery.bytes + '\n');
}
function makeEvidence(app, recovery, checkpointSequence = '1') {
  const keys = generateKeyPairSync('ed25519');
  const appBytes = readFileSync(app);
  const recBytes = readFileSync(recovery);
  const archive = {
    format: 'thelogbook-cf08-archive-integrity-v1',
    appDatabaseId: APP_DB_ID, recoveryDatabaseId: RECOVERY_DB_ID,
    recoveryGeneration: '2', checkpointSequence,
    app: { sha256: hashBuffer(appBytes), bytes: appBytes.byteLength },
    recovery: { sha256: hashBuffer(recBytes), bytes: recBytes.byteLength },
  };
  assert.deepEqual(recoveryArchiveMessage(archive), oracleMessage(archive),
    'signature canonical bytes must match an independent oracle');
  return {
    keys,
    attestation: { ...archive, signatureBase64:
      sign(null, oracleMessage(archive), keys.privateKey).toString('base64') },
    trustedSpkiBase64: keys.publicKey.export({
      format: 'der', type: 'spki',
    }).toString('base64'),
    expectedGeneration: archive.recoveryGeneration,
    minimumCheckpointSequence: checkpointSequence,
    appArchivePath: app, recoveryArchivePath: recovery,
  };
}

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
