import assert from 'node:assert/strict';
import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, readFile, open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const APP_DB_ID = '347ead53-e44d-4507-8c8f-94d1d3bf1fd5';
const RECOVERY_DB_ID = 'b06447f8-47f2-476e-9772-332af43f1c29';
const FORMAT = 'thelogbook-cf08-archive-integrity-v1';
const DECIMAL = /^[1-9][0-9]{0,14}$/;
const HEX_256 = /^[a-f0-9]{64}$/;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function canonicalDecimal(value) {
  assert.ok(typeof value === 'string' && DECIMAL.test(value)
    && String(Number(value)) === value && Number.isSafeInteger(Number(value)),
  'invalid signed Recovery checkpoint number');
  return Number(value);
}
function exactFields(value, fields) {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value),
    'missing signed Recovery evidence');
  assert.deepEqual(Object.keys(value).sort(), fields.slice().sort(),
    'unexpected or missing signed Recovery evidence fields');
}
function decodeBase64(value) {
  assert.ok(typeof value === 'string' && value.length > 0 && BASE64.test(value),
    'invalid signed Recovery evidence base64');
  const bytes = Buffer.from(value, 'base64');
  assert.equal(bytes.toString('base64'), value, 'noncanonical signed Recovery evidence base64');
  return bytes;
}
function validateBlob(value) {
  exactFields(value, ['sha256', 'bytes']);
  assert.match(value.sha256, HEX_256, 'invalid archive digest');
  assert.ok(Number.isSafeInteger(value.bytes) && value.bytes > 0,
    'invalid archive byte length');
}

/**
 * The signed bytes bind two opaque *already encrypted* archive objects to the
 * Production D1 identities, one Recovery generation and one checkpoint number.
 * The object names, completeness, secrecy and source cannot be inferred here.
 */
export function recoveryArchiveMessage(evidence) {
  exactFields(evidence, [
    'format', 'appDatabaseId', 'recoveryDatabaseId',
    'recoveryGeneration', 'checkpointSequence', 'app', 'recovery',
  ]);
  assert.equal(evidence.format, FORMAT, 'invalid archive format');
  assert.equal(evidence.appDatabaseId, APP_DB_ID, 'wrong application D1 identity');
  assert.equal(evidence.recoveryDatabaseId, RECOVERY_DB_ID, 'wrong Recovery D1 identity');
  canonicalDecimal(evidence.recoveryGeneration);
  canonicalDecimal(evidence.checkpointSequence);
  validateBlob(evidence.app);
  validateBlob(evidence.recovery);
  return Buffer.from([
    'TheLogBook:CF08:archive-integrity:v1', APP_DB_ID, RECOVERY_DB_ID,
    evidence.recoveryGeneration, evidence.checkpointSequence,
    evidence.app.sha256, String(evidence.app.bytes),
    evidence.recovery.sha256, String(evidence.recovery.bytes), '',
  ].join(String.fromCharCode(10)), 'utf8');
}

export function verifyRecoveryArchiveAttestation({
  attestation, trustedSpkiBase64, expectedGeneration, minimumCheckpointSequence,
}) {
  exactFields(attestation, [
    'format', 'appDatabaseId', 'recoveryDatabaseId',
    'recoveryGeneration', 'checkpointSequence', 'app', 'recovery', 'signatureBase64',
  ]);
  const { signatureBase64, ...evidence } = attestation;
  const message = recoveryArchiveMessage(evidence);
  assert.equal(attestation.recoveryGeneration, expectedGeneration,
    'archive Recovery generation not independently expected');
  const floor = canonicalDecimal(minimumCheckpointSequence);
  assert.ok(canonicalDecimal(attestation.checkpointSequence) >= floor,
    'archive checkpoint older than independently retained minimum');
  const signature = decodeBase64(signatureBase64);
  assert.equal(signature.length, 64, 'invalid Recovery archive signature length');
  const spki = decodeBase64(trustedSpkiBase64);
  const key = createPublicKey({ key: spki, type: 'spki', format: 'der' });
  assert.equal(key.asymmetricKeyType, 'ed25519', 'archive authority must be Ed25519');
  assert.ok(verifySignature(null, message, key, signature),
    'signed archive checksum attestation invalid');
  return evidence;
}

function fileWitness(stat) {
  return {
    dev: stat.dev, ino: stat.ino, size: stat.size,
    mtimeNs: stat.mtimeNs, ctimeNs: stat.ctimeNs,
    mode: stat.mode, nlink: stat.nlink,
  };
}

/**
 * A stable file descriptor is not a stable pathname: an atomic rename can
 * replace the named archive while the original descriptor remains unchanged.
 * This check is best-effort; the custodian must still prevent concurrent
 * filesystem writes throughout the offline verification.
 */
export async function requireOpenArchivePathIdentity(descriptor, filename) {
  const [opened, named] = await Promise.all([
    descriptor.stat({ bigint: true }), lstat(filename, { bigint: true }),
  ]);
  assert.ok(named.isFile() && named.nlink === 1n
    && named.dev === opened.dev && named.ino === opened.ino
    && named.size === opened.size && named.mtimeNs === opened.mtimeNs
    && named.ctimeNs === opened.ctimeNs && named.mode === opened.mode,
  'archive pathname changed during verification');
}

async function openArchive(path, expected) {
  const filename = resolve(path);
  const descriptor = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await descriptor.stat({ bigint: true });
    assert.ok(before.isFile() && before.size === BigInt(expected.bytes)
      && before.nlink === 1n, 'archive must be an unaliased regular file of signed size');
    await requireOpenArchivePathIdentity(descriptor, filename);
    return { descriptor, before, filename };
  } catch (error) {
    await descriptor.close();
    throw error;
  }
}

async function requireStableArchive(archive) {
  const after = await archive.descriptor.stat({ bigint: true });
  assert.deepEqual(fileWitness(after), fileWitness(archive.before),
    'archive changed during verification');
  await requireOpenArchivePathIdentity(archive.descriptor, archive.filename);
}

async function digestOpenArchive(archive, expected) {
  const hash = createHash('sha256');
  for await (const chunk of archive.descriptor.createReadStream({ autoClose: false })) {
    hash.update(chunk);
  }
  await requireStableArchive(archive);
  assert.equal(hash.digest('hex'), expected.sha256, 'archive checksum mismatch');
}

/**
 * Read-only offline object integrity check, NOT a database cold-restore test:
 * signature validity cannot prove that the signer read a complete consistent
 * cross-D1 snapshot, nor that the storage, keys or floor are independent.
 */
export async function inspectRecoveryArchive({
  attestation, trustedSpkiBase64, expectedGeneration, minimumCheckpointSequence,
  appArchivePath, recoveryArchivePath,
}) {
  assert.ok(typeof appArchivePath === 'string' && typeof recoveryArchivePath === 'string'
    && appArchivePath.length > 0 && recoveryArchivePath.length > 0
    && resolve(appArchivePath) !== resolve(recoveryArchivePath),
  'distinct offline archive objects required');
  const signed = verifyRecoveryArchiveAttestation({
    attestation, trustedSpkiBase64, expectedGeneration, minimumCheckpointSequence,
  });
  // A signature over paths with distinct names cannot prove that the two
  // inputs are distinct archive objects: a hardlink or an accidentally copied
  // application image must not masquerade as the independent Recovery image.
  assert.notEqual(signed.app.sha256, signed.recovery.sha256,
    'application and Recovery must have different archive contents');
  const app = await openArchive(appArchivePath, signed.app);
  try {
    const recovery = await openArchive(recoveryArchivePath, signed.recovery);
    try {
      assert.ok(app.before.dev !== recovery.before.dev || app.before.ino !== recovery.before.ino,
        'application and Recovery archive must be different physical files');
      await digestOpenArchive(app, signed.app);
      await digestOpenArchive(recovery, signed.recovery);
      // Keep both handles open until both digests complete and recheck the first
      // file after the second read. Neither path equality nor an earlier
      // checksum can certify file stability across the entire pair.
      await requireStableArchive(app);
      await requireStableArchive(recovery);
    } finally { await recovery.descriptor.close(); }
  } finally { await app.descriptor.close(); }
  return {
    result: 'signed-archive-bytes-match-only',
    generation: signed.recoveryGeneration,
    checkpointSequence: signed.checkpointSequence,
    operationalReadiness: 'not-attested',
    limitations: ['snapshot-provenance-and-completeness',
      'external-custody-and-encryption', 'independent-monotone-floor',
      'cold-restore-and-key-recovery', 'cross-D1-atomicity',
      'post-bookmark-writes-and-replay'],
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [manifestPath, appArchivePath, recoveryArchivePath, ...rest] = process.argv.slice(2);
  Promise.resolve().then(async () => {
    assert.ok(manifestPath && appArchivePath && recoveryArchivePath && rest.length === 0,
      'three offline file arguments required');
    const manifestFile = await open(manifestPath, constants.O_RDONLY | constants.O_NOFOLLOW);
    let bytes;
    try {
      const metadata = await manifestFile.stat();
      assert.ok(metadata.isFile() && metadata.size > 0 && metadata.size <= 16_384,
        'signed archive manifest missing or too large');
      bytes = await readFile(manifestFile);
    } finally { await manifestFile.close(); }
    return inspectRecoveryArchive({
      attestation: JSON.parse(bytes.toString('utf8')),
      appArchivePath, recoveryArchivePath,
      trustedSpkiBase64: process.env.LOGBOOK_RECOVERY_ARCHIVE_TRUSTED_SPKI,
      expectedGeneration: process.env.LOGBOOK_EXPECTED_RECOVERY_GENERATION,
      minimumCheckpointSequence: process.env.LOGBOOK_RECOVERY_ARCHIVE_MINIMUM_SEQUENCE,
    });
  }).then(value => console.log(JSON.stringify(value)), () => {
    console.error('Signed Recovery archive integrity evidence invalid: STOP; no restore authorized');
    process.exitCode = 1;
  });
}
