// Independent Node crypto oracle for the custodian. No imports from the Worker
// implementation: matching a proof must not depend on duplicating its bug.
import { createDecipheriv, timingSafeEqual } from 'node:crypto';

const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
function b64(value, bytes) {
  if (typeof value !== 'string' || value.length > 512 || !BASE64.test(value)) throw Error('bad');
  const buf = Buffer.from(value, 'base64');
  if (buf.length !== bytes || buf.toString('base64') !== value) throw Error('bad');
  return buf;
}
function fields(value, expected) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype
    && Object.keys(value).sort().join(',') === expected.sort().join(',');
}

export function verifySec1cWithNode(challenge, proof, independentSecret) {
  let key;
  let plain;
  let expected;
  try {
    if (!fields(challenge, ['format','session','challenge','expiresAtMs','signature'])
      || !fields(proof, ['format','session','challenge','expiresAtMs','iv','ciphertext','tag'])
      || challenge.format !== 'thelogbook-sec1c-challenge-v1'
      || proof.format !== 'thelogbook-sec1c-proof-v1'
      || challenge.session !== proof.session || challenge.challenge !== proof.challenge
      || challenge.expiresAtMs !== proof.expiresAtMs
      || !Number.isSafeInteger(challenge.expiresAtMs)) return false;
    b64(challenge.session, 32);
    b64(challenge.signature, 64);
    expected = b64(challenge.challenge, 32);
    key = b64(independentSecret, 32);
    const iv = b64(proof.iv, 12);
    const ciphertext = b64(proof.ciphertext, 32);
    const tag = b64(proof.tag, 16);
    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
    decipher.setAAD(Buffer.from('thelogbook:SEC1C:KEK-proof:v1\n'
      + challenge.session + '\n' + challenge.challenge + '\n' + challenge.expiresAtMs, 'utf8'));
    decipher.setAuthTag(tag);
    plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return plain.length === expected.length && timingSafeEqual(plain, expected);
  } catch { return false; }
  finally {
    key?.fill(0);
    plain?.fill(0);
    expected?.fill(0);
  }
}
