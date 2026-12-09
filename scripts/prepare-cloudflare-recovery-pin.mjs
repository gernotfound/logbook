import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  recoveryPinMessage, RECOVERY_PIN_FORMAT, RECOVERY_PIN_DATABASE_ID,
  verifyRecoveryPinAttestation,
} from './verify-cloudflare-recovery-pin-attestation.mjs';

// The custodian supplies the generation and independent monotone floor.
// Never derive either from D1, or generate/handle a signing private key here.
function approvedMessage(generation, minimumGeneration) {
  const message = recoveryPinMessage(generation);
  recoveryPinMessage(minimumGeneration);
  assert.ok(Number(generation) >= Number(minimumGeneration),
    'Recovery generation is older than independent minimum');
  return message;
}

function prepare(args) {
  const [mode, generation, minimumGeneration, ...files] = args;
  const message = approvedMessage(generation, minimumGeneration);
  if (mode === 'message') {
    assert.equal(files.length, 0, 'unexpected message arguments');
    return message;
  }
  assert.ok(mode === 'assemble' && files.length === 2,
    'expected assemble with signature and trusted public SPKI paths');
  const [signaturePath, trustedSpkiPath] = files;
  const signature = readFileSync(signaturePath);
  const trustedSpki = readFileSync(trustedSpkiPath);
  assert.equal(signature.length, 64, 'invalid Recovery pin signature length');

  const attestation = {
    format: RECOVERY_PIN_FORMAT,
    databaseId: RECOVERY_PIN_DATABASE_ID,
    generation,
    signatureBase64: signature.toString('base64'),
  };
  // Verify against the separately authenticated public key before emitting
  // any evidence. The external signer is not an authority on the trusted key.
  verifyRecoveryPinAttestation({
    attestation,
    trustedSpkiBase64: trustedSpki.toString('base64'),
    minimumGeneration,
    expectedGeneration: generation,
  });
  return Buffer.from(JSON.stringify(attestation) + '\n', 'utf8');
}

try {
  process.stdout.write(prepare(process.argv.slice(2)));
} catch {
  // Do not print operator paths, input values or cryptographic exceptions.
  console.error('Recovery pin preparation failed: check approved generation, independent floor, signature and trusted public key');
  process.exitCode = 1;
}
