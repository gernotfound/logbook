import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { recoveryPinMessage } from '../../scripts/verify-cloudflare-recovery-pin-attestation.mjs';
import { recoveryArchiveMessage } from '../../scripts/verify-cloudflare-recovery-archive-integrity.mjs';

export const APP_DB_ID = '347ead53-e44d-4507-8c8f-94d1d3bf1fd5';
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
export function makeEvidence(app, recovery, checkpointSequence = '1', recoveryGeneration = '2') {
  const keys = generateKeyPairSync('ed25519');
  const appBytes = readFileSync(app);
  const recBytes = readFileSync(recovery);
  const archive = {
    format: 'thelogbook-cf08-archive-integrity-v1',
    appDatabaseId: APP_DB_ID, recoveryDatabaseId: RECOVERY_DB_ID,
    recoveryGeneration, checkpointSequence,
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

export function signedEvidence(generation = '2') {
  const keys = generateKeyPairSync('ed25519');
  const publicSpki = keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const message = Buffer.from('TheLogBook:CF08:recovery-pin:v1'
    + String.fromCharCode(10) + RECOVERY_DB_ID
    + String.fromCharCode(10) + generation + String.fromCharCode(10));
  assert.deepEqual(recoveryPinMessage(generation), message,
    'signature canonical bytes must match an independently built oracle');
  const attestation = {
    format: 'thelogbook-cf08-recovery-pin-v1', databaseId: RECOVERY_DB_ID,
    generation, signatureBase64: sign(null, message, keys.privateKey).toString('base64'),
  };
  return {
    keys, attestation, trustedSpkiBase64: publicSpki,
    expectedGeneration: generation, minimumGeneration: generation,
  };
}
