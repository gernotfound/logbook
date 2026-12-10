import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { signedEvidence } from './recovery-archive-fixture.mjs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  RECOVERY_PIN_DATABASE_ID, RECOVERY_PIN_FORMAT,
  verifyRecoveryPinAttestation,
} from '../../scripts/verify-cloudflare-recovery-pin-attestation.mjs';

const expectedDatabaseId = 'b06447f8-47f2-476e-9772-332af43f1c29';
const expectedFormat = 'thelogbook-cf08-recovery-pin-v1';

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
    { ...original, trustedSpkiBase64: Buffer.concat([
      Buffer.from(original.trustedSpkiBase64, 'base64'), Buffer.from([0]),
    ]).toString('base64') },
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
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.scripts['verify:cloudflare:identity-recovery'],
    'node scripts/check-cloudflare-recovery-phase-d1.mjs',
    'operator command must verify both D1 and signed pin, not only Workers');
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

void test('offline operator prepares canonical bytes and assembles only independently verified pin evidence', () => {
  const dir = mkdtempSync(join(tmpdir(), 'logbook-pin-'));
  const cli = fileURLToPath(new URL('../../scripts/prepare-cloudflare-recovery-pin.mjs', import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { timeout: 5000 });
  const expected = Buffer.from('TheLogBook:CF08:recovery-pin:v1\n'
    + expectedDatabaseId + '\n3\n', 'utf8');
  try {
    const message = run('message', '3', '2');
    assert.equal(message.status, 0);
    assert.deepEqual(message.stdout, expected);
    assert.equal(message.stderr.length, 0);

    const signer = generateKeyPairSync('ed25519');
    const other = generateKeyPairSync('ed25519');
    const publicDer = signer.publicKey.export({ format: 'der', type: 'spki' });
    const signaturePath = join(dir, 'signature.bin');
    const trustedPath = join(dir, 'trusted.der');
    const otherPath = join(dir, 'other.der');
    const trailingPath = join(dir, 'trailing.der');
    const badSignaturePath = join(dir, 'invalid.bin');
    const signature = sign(null, expected, signer.privateKey);
    writeFileSync(signaturePath, signature);
    writeFileSync(trustedPath, publicDer);
    writeFileSync(otherPath, other.publicKey.export({ format: 'der', type: 'spki' }));
    writeFileSync(trailingPath, Buffer.concat([publicDer, Buffer.from([0])]));
    writeFileSync(badSignaturePath, signature.subarray(0, 63));

    const assembled = run('assemble', '3', '2', signaturePath, trustedPath);
    assert.equal(assembled.status, 0);
    assert.equal(assembled.stderr.length, 0);
    const attestation = JSON.parse(assembled.stdout.toString('utf8'));
    assert.deepEqual(attestation, {
      format: expectedFormat, databaseId: expectedDatabaseId, generation: '3',
      signatureBase64: signature.toString('base64'),
    });
    const verified = verifyRecoveryPinAttestation({
      attestation, trustedSpkiBase64: publicDer.toString('base64'),
      minimumGeneration: '2', expectedGeneration: '3',
    });
    assert.equal(verified.operationalReadiness, 'not-attested');

    for (const args of [
      ['message', '2', '3'],
      ['message', '03', '2'],
      ['message', '1', '1'],
      ['message', '3'],
      ['message', '3', '2', 'extra'],
      ['assemble', '2', '2', signaturePath, trustedPath],
      ['assemble', '3', '4', signaturePath, trustedPath],
      ['assemble', '3', '2', signaturePath, otherPath],
      ['assemble', '3', '2', signaturePath, trailingPath],
      ['assemble', '3', '2', badSignaturePath, trustedPath],
      ['assemble', '3', '2', signaturePath],
      ['assemble', '3', '2', join(dir, 'missing.bin'), trustedPath],
    ]) {
      const result = run(...args);
      assert.equal(result.status, 1, args.join(' '));
      assert.equal(result.stdout.length, 0);
      assert.match(result.stderr.toString('utf8'), /Recovery pin preparation failed/);
      assert.ok(!result.stderr.toString('utf8').includes(dir));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
