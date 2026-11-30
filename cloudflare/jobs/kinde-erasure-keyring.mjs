import { createKindeErasureTargetCodec } from './kinde-erasure-target.mjs';

async function importCodec(issuer, keyId, encoded, enrollment) {
  if (typeof encoded !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(encoded)) {
    throw new Error('kinde-erasure-keyring-unavailable');
  }
  const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
  try {
    if (bytes.length !== 32 || btoa(String.fromCharCode(...bytes)) !== encoded) {
      throw new Error('invalid-key');
    }
    const key = await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false,
      enrollment ? ['encrypt', 'decrypt'] : ['decrypt']);
    return createKindeErasureTargetCodec({ issuer, keyId, key });
  } catch { throw new Error('kinde-erasure-keyring-unavailable'); }
  finally { bytes.fill(0); }
}

/**
 * The immutable target's keyId chooses its decryptor. New enrollment always
 * seals with the current key; the scheduled worker only needs decryption.
 * The previous key must stay available until every target of its generation
 * has completed, since SQL explicitly forbids rewriting the ciphertext.
 * @param {string} issuer
 * @param {any} env Trusted Worker secret bindings, never client input.
 * @param {boolean} enrollment
 */
export async function createKindeErasureKeyring(issuer, env, enrollment) {
  const currentId = env?.KINDE_ERASURE_KEY_ID;
  const current = env?.KINDE_ERASURE_KEY_B64;
  const previousId = env?.KINDE_ERASURE_PREVIOUS_KEY_ID;
  const previous = env?.KINDE_ERASURE_PREVIOUS_KEY_B64;
  const hasPrevious = previousId !== undefined || previous !== undefined;
  if (hasPrevious && (typeof previousId !== 'string' || typeof previous !== 'string'
    || previousId === currentId || previous === current)) {
    throw new Error('kinde-erasure-keyring-unavailable');
  }
  const active = await importCodec(issuer, currentId, current, enrollment);
  const old = hasPrevious ? await importCodec(issuer, previousId, previous, false) : null;
  return {
    /** @param {{uid: string, subject: string}} identity */
    async seal(identity) {
      if (!enrollment) throw new Error('kinde-erasure-target-unavailable');
      return active.seal(identity);
    },
    /** @param {string} uid @param {unknown} record */
    open(uid, record) {
      const id = record && typeof record === 'object' && 'keyId' in record ? record.keyId : null;
      if (id === currentId) return active.open(uid, record);
      if (old && id === previousId) return old.open(uid, record);
      throw new Error('kinde-erasure-target-unavailable');
    },
  };
}
