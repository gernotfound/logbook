// Candidate-only SEC-1C proof: NOT imported by the deployed API dispatcher.
// A future operator-only invocation must authenticate a private service-binding
// transport; this module additionally verifies an ephemeral signed challenge.
const ENC = new TextEncoder();
const REQUEST_FORMAT = 'thelogbook-sec1c-challenge-v1';
const PROOF_FORMAT = 'thelogbook-sec1c-proof-v1';
const SIGNING_CONTEXT = 'thelogbook:SEC1C:operator-request:v1';
const PROOF_CONTEXT = 'thelogbook:SEC1C:KEK-proof:v1';
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const MAX_LIFETIME_MS = 60_000;
const MAX_SESSION_LIFETIME_MS = 10 * 60_000;

export class Sec1cRejected extends Error {
  constructor() { super('sec1c-unavailable'); this.name = 'Sec1cRejected'; }
}
function exact(value, fields) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype
    && Object.keys(value).sort().join(',') === fields.slice().sort().join(',');
}
function decode(value, length) {
  if (typeof value !== 'string' || value.length > 512 || !BASE64.test(value)) throw new Sec1cRejected();
  try {
    const bytes = Uint8Array.from(atob(value), c => c.charCodeAt(0));
    if ((length !== undefined && bytes.length !== length)
      || btoa(String.fromCharCode(...bytes)) !== value) throw new Sec1cRejected();
    return bytes;
  } catch { throw new Sec1cRejected(); }
}
const encode = bytes => btoa(String.fromCharCode(...bytes));
const transcript = c => ENC.encode(SIGNING_CONTEXT + '\n' + c.session + '\n' + c.challenge + '\n' + c.expiresAtMs);
const aad = c => ENC.encode(PROOF_CONTEXT + '\n' + c.session + '\n' + c.challenge + '\n' + c.expiresAtMs);
function challengeShape(value) {
  if (!exact(value, ['format','session','challenge','expiresAtMs','signature'])
    || value.format !== REQUEST_FORMAT || !Number.isSafeInteger(value.expiresAtMs)) {
    throw new Sec1cRejected();
  }
  return value;
}
async function aesKey(secret, cryptoImpl) {
  const raw = decode(secret, 32);
  try { return await cryptoImpl.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt','decrypt']); }
  finally { raw.fill(0); }
}

// Runs only from an independently authorized, private operator invocation.
// No D1, account, AuthGate, journal, storage or public request is involved.
export async function makeSec1cProof(challenge, env, { nowMs = Date.now(), cryptoImpl = crypto } = {}) {
  try {
    const c = challengeShape(challenge);
    const sessionExpiry = Number(env?.CF05_SEC1C_SESSION_EXPIRES_AT_MS);
    if (env?.CF05_SEC1C_ENABLED !== 'one-off'
      || c.session !== env.CF05_SEC1C_OPERATOR_SESSION
      || typeof env.CF05_SEC1C_SESSION_EXPIRES_AT_MS !== 'string'
      || !/^\\d{13}$/.test(env.CF05_SEC1C_SESSION_EXPIRES_AT_MS)
      || !Number.isSafeInteger(sessionExpiry)
      || !Number.isSafeInteger(nowMs) || sessionExpiry <= nowMs
      || sessionExpiry - nowMs > MAX_SESSION_LIFETIME_MS
      || c.expiresAtMs <= nowMs || c.expiresAtMs - nowMs > MAX_LIFETIME_MS
      || c.expiresAtMs > sessionExpiry) throw new Sec1cRejected();
    const nonce = decode(c.challenge, 32);
    decode(c.session, 32); // Canonical session bytes are part of the signed transcript.
    const signature = decode(c.signature, 64);
    const publicSpki = decode(env.CF05_SEC1C_OPERATOR_PUBLIC_KEY);
    if (publicSpki.length < 60 || publicSpki.length > 160) throw new Sec1cRejected();
    const publicKey = await cryptoImpl.subtle.importKey('spki', publicSpki,
      { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    if (!await cryptoImpl.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' },
      publicKey, signature, transcript(c))) throw new Sec1cRejected();
    const key = await aesKey(env.CLOUD_ACCOUNT_KEK_V1, cryptoImpl);
    const iv = cryptoImpl.getRandomValues(new Uint8Array(12));
    const sealed = new Uint8Array(await cryptoImpl.subtle.encrypt({
      name: 'AES-GCM', iv, additionalData: aad(c), tagLength: 128,
    }, key, nonce));
    return { format: PROOF_FORMAT, session: c.session, challenge: c.challenge,
      expiresAtMs: c.expiresAtMs, iv: encode(iv),
      ciphertext: encode(sealed.subarray(0, 32)), tag: encode(sealed.subarray(32)) };
  } catch { throw new Sec1cRejected(); }
}

// The custodian runs this OFFLINE with the independent KEK copy. Never print,
// upload or log the secret, decrypted plaintext, proof or intermediate buffers.
export async function verifySec1cProof(challenge, proof, independentSecret,
  { cryptoImpl = crypto } = {}) {
  let plaintext;
  let iv;
  let ciphertext;
  let tag;
  let expected;
  let combined;
  try {
    const c = challengeShape(challenge);
    if (!exact(proof, ['format','session','challenge','expiresAtMs','iv','ciphertext','tag'])
      || proof.format !== PROOF_FORMAT
      || c.session !== proof.session || c.challenge !== proof.challenge
      || c.expiresAtMs !== proof.expiresAtMs) return false;
    // Expiration is enforced when the Worker creates the proof. A custodian
    // can authenticate the already issued proof later on an offline device.
    iv = decode(proof.iv, 12);
    ciphertext = decode(proof.ciphertext, 32);
    tag = decode(proof.tag, 16);
    expected = decode(c.challenge, 32);
    combined = new Uint8Array(48);
    combined.set(ciphertext); combined.set(tag, 32);
    const key = await aesKey(independentSecret, cryptoImpl);
    plaintext = new Uint8Array(await cryptoImpl.subtle.decrypt({
      name: 'AES-GCM', iv, additionalData: aad(c), tagLength: 128,
    }, key, combined));
    let diff = plaintext.length ^ expected.length;
    for (let i = 0; i < 32; i++) diff |= (plaintext[i] ?? 0) ^ expected[i];
    return diff === 0;
  } catch { return false; }
  finally {
    for (const bytes of [plaintext, expected, combined, ciphertext, tag, iv]) bytes?.fill(0);
  }
}

// Prepare the operator identity before provisioning the temporary public key
// and session. The non-exportable signing key remains in this process only.
export async function prepareLocalSec1cOperator({ cryptoImpl = crypto } = {}) {
  const keys = await cryptoImpl.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' },
    false, ['sign','verify']);
  const session = encode(cryptoImpl.getRandomValues(new Uint8Array(32)));
  const operatorPublicKey = encode(new Uint8Array(
    await cryptoImpl.subtle.exportKey('spki', keys.publicKey)));
  return {
    session, operatorPublicKey,
    async signChallenge({ nowMs = Date.now() } = {}) {
      if (!Number.isSafeInteger(nowMs) || nowMs < 0
        || nowMs > Number.MAX_SAFE_INTEGER - MAX_LIFETIME_MS) throw new Sec1cRejected();
      const challenge = encode(cryptoImpl.getRandomValues(new Uint8Array(32)));
      const unsigned = { format: REQUEST_FORMAT, session, challenge,
        expiresAtMs: nowMs + MAX_LIFETIME_MS };
      const signature = encode(new Uint8Array(await cryptoImpl.subtle.sign({ name: 'ECDSA',
        hash: 'SHA-256' }, keys.privateKey, transcript(unsigned))));
      return { ...unsigned, signature };
    },
  };
}

export async function createLocalSec1cChallenge({ cryptoImpl = crypto, nowMs = Date.now() } = {}) {
  const operator = await prepareLocalSec1cOperator({ cryptoImpl });
  return { request: await operator.signChallenge({ nowMs }),
    operatorPublicKey: operator.operatorPublicKey };
}
