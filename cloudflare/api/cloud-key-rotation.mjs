import {
  CloudKeyUnavailableError, bytesToBase64, canonicalBase64, sortedObjectKeys,
  unwrapCloudAccountDataKey, validUid, wrappingKey,
} from './cloud-key-crypto.mjs';

const FORMAT = 'thelogbook-wrapped-account-key';
const AAD_PREFIX = 'thelogbook:server-wrapped-adk:v2:owner:';
const encoder = new TextEncoder();

function aad(uid, revision) {
  if (!validUid(uid) || !Number.isSafeInteger(revision) || revision < 1 || revision % 2 !== 1) {
    throw new CloudKeyUnavailableError();
  }
  return encoder.encode(revision === 1 ? AAD_PREFIX + uid
    : 'thelogbook:server-wrapped-adk:v2:consent:' + JSON.stringify([uid, revision]));
}
function validateRotatedEnvelope(uid, raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)
    || Object.getPrototypeOf(raw) !== Object.prototype
    || sortedObjectKeys(raw).join(',') !== 'ciphertext,format,iv,keyVersion,tag,uid,version'
    || raw.uid !== uid || raw.format !== FORMAT || raw.version !== 1
    || raw.keyVersion !== 2) throw new CloudKeyUnavailableError();
  return {
    iv: canonicalBase64(raw.iv, 12),
    ciphertext: canonicalBase64(raw.ciphertext, 32),
    tag: canonicalBase64(raw.tag, 16),
  };
}

async function wrapRotatedCloudAccountDataKey(uid, dataKey, secret, revision = 1) {
  if (!validUid(uid) || !(dataKey instanceof Uint8Array) || dataKey.length !== 32) {
    throw new CloudKeyUnavailableError();
  }
  try {
    const key = await wrappingKey(secret);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encoded = new Uint8Array(await crypto.subtle.encrypt({
      name: 'AES-GCM', iv, additionalData: aad(uid, revision), tagLength: 128,
    }, key, Uint8Array.from(dataKey)));
    return {
      format: FORMAT, version: 1, keyVersion: 2, uid,
      iv: bytesToBase64(iv),
      ciphertext: bytesToBase64(encoded.subarray(0, 32)),
      tag: bytesToBase64(encoded.subarray(32)),
    };
  } catch {
    throw new CloudKeyUnavailableError();
  }
}

async function unwrapRotatedCloudAccountDataKey(uid, wrapped, secret, revision = 1) {
  const { iv, ciphertext, tag } = validateRotatedEnvelope(uid, wrapped);
  try {
    const key = await wrappingKey(secret);
    const combined = new Uint8Array(48);
    combined.set(ciphertext);
    combined.set(tag, 32);
    return new Uint8Array(await crypto.subtle.decrypt({
      name: 'AES-GCM', iv, additionalData: aad(uid, revision), tagLength: 128,
    }, key, combined));
  } catch {
    throw new CloudKeyUnavailableError();
  } finally {
    ciphertext.fill(0);
    tag.fill(0);
    iv.fill(0);
  }
}

/**
 * Synthetic rehearsal only. Production Workers keep wrapping with
 * CLOUD_ACCOUNT_KEK_V1 / keyVersion 1 until a dedicated rotation GO.
 * The current KEK unwraps the live envelope; the candidate KEK wraps a
 * distinct keyVersion 2 envelope. A failed unwrap leaves the original bytes.
 */
export async function rehearseCloudAccountKekRotation({
  uid, envelope, currentKek, nextKek, revision = 1,
}) {
  if (typeof currentKek !== 'string' || typeof nextKek !== 'string' || currentKek === nextKek) {
    throw new CloudKeyUnavailableError();
  }
  const dataKey = await unwrapCloudAccountDataKey(uid, envelope, currentKek, revision);
  try {
    const rotated = await wrapRotatedCloudAccountDataKey(uid, dataKey, nextKek, revision);
    const recovered = await unwrapRotatedCloudAccountDataKey(uid, rotated, nextKek, revision);
    try {
      if (recovered.length !== dataKey.length
        || recovered.some((byte, index) => byte !== dataKey[index])) {
        throw new CloudKeyUnavailableError();
      }
    } finally {
      recovered.fill(0);
    }
    return rotated;
  } finally {
    dataKey.fill(0);
  }
}

export { unwrapRotatedCloudAccountDataKey };
