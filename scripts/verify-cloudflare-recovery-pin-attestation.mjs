import assert from 'node:assert/strict';
import { createPublicKey, verify as verifySignature } from 'node:crypto';

const RECOVERY_DB_ID = 'b06447f8-47f2-476e-9772-332af43f1c29';
const FORMAT = 'thelogbook-cf08-recovery-pin-v1';
const CANONICAL_GENERATION = /^[1-9][0-9]{0,14}$/;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

// Domain separation prevents a signature issued for another operational
// purpose from authorizing a Recovery generation.
export function recoveryPinMessage(generation) {
  assert.ok(typeof generation === 'string' && CANONICAL_GENERATION.test(generation)
    && String(Number(generation)) === generation && Number(generation) >= 2,
  'invalid signed Recovery generation');
  return Buffer.from(['TheLogBook:CF08:recovery-pin:v1', RECOVERY_DB_ID,
    generation, ''].join(String.fromCharCode(10)), 'utf8');
}

function canonicalBase64(value, label) {
  assert.ok(typeof value === 'string' && value.length > 0
    && BASE64.test(value), 'invalid ' + label);
  const bytes = Buffer.from(value, 'base64');
  assert.equal(bytes.toString('base64'), value, 'noncanonical ' + label);
  return bytes;
}

/**
 * Operator-only, offline authenticity check. The trusted Ed25519 public key
 * and minimum acceptable generation MUST come from independently authenticated,
 * non-rollbackable custody; neither this function nor a signed file proves
 * those operational facts. The signature does not prove backup recoverability.
 */
export function verifyRecoveryPinAttestation({
  attestation, trustedSpkiBase64, minimumGeneration, expectedGeneration,
}) {
  assert.ok(attestation && typeof attestation === 'object'
    && !Array.isArray(attestation), 'Recovery pin attestation missing');
  assert.deepEqual(Object.keys(attestation).sort(),
    ['databaseId', 'format', 'generation', 'signatureBase64'].sort(),
  'Recovery pin attestation has missing or unapproved fields');
  assert.equal(attestation.format, FORMAT, 'Recovery pin attestation format mismatch');
  assert.equal(attestation.databaseId, RECOVERY_DB_ID,
    'Recovery pin attestation targets another database');
  const message = recoveryPinMessage(attestation.generation);
  assert.equal(expectedGeneration, attestation.generation,
    'Recovery pin attestation does not match operator expectation');
  recoveryPinMessage(minimumGeneration);
  assert.ok(Number(attestation.generation) >= Number(minimumGeneration),
    'Recovery pin attestation is older than independent minimum generation');
  const signature = canonicalBase64(attestation.signatureBase64,
    'Recovery pin signature');
  assert.equal(signature.length, 64, 'invalid Recovery pin signature length');
  const spki = canonicalBase64(trustedSpkiBase64,
    'trusted Recovery Ed25519 public key');
  const key = createPublicKey({ key: spki, format: 'der', type: 'spki' });
  assert.equal(key.asymmetricKeyType, 'ed25519', 'Recovery public key must use Ed25519');
  // The trusted key must identify exactly one DER object; permissive decoders
  // can otherwise ignore trailing bytes when importing a key.
  assert.ok(key.export({ format: 'der', type: 'spki' }).equals(spki),
    'noncanonical trusted Recovery Ed25519 public key');
  assert.ok(verifySignature(null, message, key, signature),
    'Recovery pin attestation signature invalid');
  return {
    result: 'signed-recovery-pin-evidence-only',
    generation: attestation.generation,
    operationalReadiness: 'not-attested',
    limitations: ['public-key-custody', 'independent-floor-custody',
      'external-backup-recovery', 'D1-cross-database-atomicity'],
  };
}

export const RECOVERY_PIN_FORMAT = FORMAT;
export const RECOVERY_PIN_DATABASE_ID = RECOVERY_DB_ID;
