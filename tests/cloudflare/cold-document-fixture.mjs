import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';

/**
 * Independent byte-level oracle for the client cloud document envelope.
 * This intentionally does not reuse the app encoder: the test witnesses a
 * cold D1/KEK recovery at the actual Worker HTTP and SQLite boundaries.
 */
export function syntheticSealedDocument(uid, path, key, replicaId, sentinel) {
  const writer = { slot: 's00', replicaId, generation: 1, seq: 1, consentRevision: 1 };
  const sync = { protocolVersion: 3, clock: { s00: 1 }, writer, fields: {} };
  const nonce = randomBytes(24);
  // Canonical AAD from the documented cloud-document v1 wire protocol:
  // sorted public metadata keys and writer fields, not application plaintext.
  const aad = new TextEncoder().encode(JSON.stringify([
    'thelogbook-cloud-document', 1, uid, path, 1,
    { clock: { s00: 1 }, fields: {}, protocolVersion: 3,
      writer: { consentRevision: 1, generation: 1, replicaId, seq: 1, slot: 's00' } },
  ]));
  const plaintext = new TextEncoder().encode(JSON.stringify({
    business: { sentinel }, fields: {},
  }));
  const ciphertext = xchacha20poly1305(key, nonce, aad).encrypt(plaintext);
  return {
    _schemaVersion: 1, _sync: sync,
    _sealed: {
      format: 'thelogbook-cloud-document', version: 1,
      nonce: nonce.toString('base64url'),
      ciphertext: Buffer.from(ciphertext).toString('base64url'),
    },
  };
}

// Authenticate the exact bytes returned by the scan, even if the source
// process and the original encoder state no longer exist.
export function openColdDocument(uid, path, key, replicaId, document) {
  const { _schemaVersion, _sync, _sealed } = document;
  assert.equal(_schemaVersion, 1);
  assert.equal(_sealed.format, 'thelogbook-cloud-document');
  assert.equal(_sealed.version, 1);
  const writer = { consentRevision: 1, generation: 1, replicaId, seq: 1, slot: 's00' };
  const sync = { clock: { s00: 1 }, fields: {}, protocolVersion: 3, writer };
  assert.deepEqual(_sync, sync);
  const aad = Buffer.from(JSON.stringify([_sealed.format, _sealed.version, uid, path, _schemaVersion, sync]));
  const nonce = Buffer.from(_sealed.nonce, 'base64url');
  const decoded = xchacha20poly1305(key, nonce, aad).decrypt(Buffer.from(_sealed.ciphertext, 'base64url'));
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decoded));
}
