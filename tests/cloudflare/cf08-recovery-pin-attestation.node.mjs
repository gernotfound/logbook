import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  RECOVERY_PIN_DATABASE_ID, RECOVERY_PIN_FORMAT, recoveryPinMessage,
  verifyRecoveryPinAttestation,
} from '../../scripts/verify-cloudflare-recovery-pin-attestation.mjs';

const expectedDatabaseId = 'b06447f8-47f2-476e-9772-332af43f1c29';
const expectedFormat = 'thelogbook-cf08-recovery-pin-v1';

function signedEvidence(generation = '2') {
  const keys = generateKeyPairSync('ed25519');
  const publicSpki = keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const message = Buffer.from('TheLogBook:CF08:recovery-pin:v1'
    + String.fromCharCode(10) + expectedDatabaseId
    + String.fromCharCode(10) + generation + String.fromCharCode(10));
  assert.deepEqual(recoveryPinMessage(generation), message,
    'signature canonical bytes must match an independently built oracle');
  const attestation = {
    format: expectedFormat, databaseId: expectedDatabaseId,
    generation, signatureBase64: sign(null, message, keys.privateKey).toString('base64'),
  };
  return {
    keys, attestation, trustedSpkiBase64: publicSpki,
    expectedGeneration: generation, minimumGeneration: generation,
  };
}

void test('signed external Recovery generation matches trusted key and independent floor', () => {
  // A drift in production constants must fail independently of the synthetic signer.
  assert.equal(RECOVERY_PIN_DATABASE_ID, expectedDatabaseId);
  assert.equal(RECOVERY_PIN_FORMAT, expectedFormat);
  for (const generation of ['2', '3', '100']) {
    const evidence = signedEvidence(generation);
    const result = verifyRecoveryPinAttestation(evidence);
    assert.equal(result.generation, generation);
    assert.equal(result.result, 'signed-recovery-pin-evidence-only');
    assert.equal(result.operationalReadiness, 'not-attested');
    assert.ok(result.limitations.includes('public-key-custody'));
  }
});

void test('signed Recovery evidence rejects replay, changed target, wrong signature, invalid key and ambiguous formats', () => {
  const original = signedEvidence('3');
  const other = signedEvidence('3');
  const bad = [
    { ...original, minimumGeneration: '4' },
    { ...original, minimumGeneration: '03' },
    { ...original, minimumGeneration: '1' },
    { ...original, expectedGeneration: '2' },
    { ...original, trustedSpkiBase64: other.trustedSpkiBase64 },
    { ...original, trustedSpkiBase64: 'not-base64' },
    { ...original, attestation: { ...original.attestation, generation: '2' } },
    { ...original, attestation: { ...original.attestation, generation: '03' } },
    { ...original, attestation: { ...original.attestation, generation: 3 } },
    { ...original, attestation: { ...original.attestation,
      databaseId: '00000000-0000-0000-0000-000000000000' } },
    { ...original, attestation: { ...original.attestation, format: 'unknown' } },
    { ...original, attestation: { ...original.attestation, unapproved: 'extra' } },
    { ...original, attestation: { ...original.attestation,
      signatureBase64: original.attestation.signatureBase64.slice(0, -2) + 'AA' } },
    { ...original, attestation: { ...original.attestation,
      signatureBase64: original.attestation.signatureBase64.replace(/.$/, '') } },
    { ...original, attestation: null },
  ];
  for (const item of bad) assert.throws(() => verifyRecoveryPinAttestation(item));
});

void test('a signature issued for another context cannot authorize the Production Recovery pin', () => {
  const evidence = signedEvidence('2');
  const unrelated = Buffer.from('some-other-purpose');
  const altered = { ...evidence, attestation: {
    ...evidence.attestation,
    signatureBase64: sign(null, unrelated, evidence.keys.privateKey).toString('base64'),
  } };
  assert.throws(() => verifyRecoveryPinAttestation(altered),
    /signature invalid/);
});

void test('operator CLI refuses open-phase checks without independently signed evidence', () => {
  // Synthetic tokens would cause an HTTP attempt if the fail-closed check
  // were removed. The negative path must exit before any provider read.
  const cli = new URL('../../scripts/check-cloudflare-recovery-phase-d1.mjs', import.meta.url);
  const processResult = spawnSync(process.execPath, [fileURLToPath(cli), 'armed'], {
    env: {
      CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32),
      CLOUDFLARE_API_TOKEN: 'synthetic-worker',
      CLOUDFLARE_D1_READ_TOKEN: 'synthetic-d1',
      LOGBOOK_EXPECTED_RECOVERY_GENERATION: '2',
    },
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.equal(processResult.status, 1);
  assert.match(processResult.stderr, /STOP, no rollout attested/);
  assert.doesNotMatch(processResult.stdout, /signed-recovery-pin-evidence-only/);
});
