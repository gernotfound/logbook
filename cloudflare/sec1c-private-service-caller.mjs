// Invoked only by a separately authenticated operator Worker (not deployed
// here). A binding to the named Sec1cOperator entrypoint is the transport
// capability; the signed, short-lived challenge is an independent gate.
const INTERNAL_URL = 'https://sec1c-operator.internal/__internal/sec1c/kek-proof';
const MAX_PROOF_BYTES = 1024;

export class Sec1cTransportRejected extends Error {
  constructor() { super('sec1c-transport-unavailable'); this.name = 'Sec1cTransportRejected'; }
}

async function untilDeadline(promise, deadline) {
  const ms = deadline - Date.now();
  if (ms <= 0) throw new Sec1cTransportRejected();
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Sec1cTransportRejected()), ms);
    })]);
  } finally { clearTimeout(timer); }
}

export async function requestSec1cOverBinding(binding, signedChallenge) {
  try {
    if (typeof binding?.fetch !== 'function') throw new Sec1cTransportRejected();
    const body = JSON.stringify(signedChallenge);
    if (typeof body !== 'string' || new TextEncoder().encode(body).byteLength > 1024) {
      throw new Sec1cTransportRejected();
    }
    const deadline = Date.now() + 2_500;
    const response = await untilDeadline(binding.fetch(new Request(INTERNAL_URL, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body,
    })), deadline);
    if (response.status !== 200 || response.headers.get('cache-control') !== 'no-store'
      || response.headers.get('content-type')?.split(';')[0] !== 'application/json') {
      throw new Sec1cTransportRejected();
    }
    const len = response.headers.get('content-length');
    if (len !== null && (!/^\d+$/.test(len) || Number(len) > MAX_PROOF_BYTES)) {
      throw new Sec1cTransportRejected();
    }
    if (!response.body) throw new Sec1cTransportRejected();
    const reader = response.body.getReader();
    let size = 0;
    const chunks = [];
    let complete = false;
    try {
      for (let count = 0; count <= 16; count++) {
        const part = await untilDeadline(reader.read(), deadline);
        if (part.done) { complete = true; break; }
        size += part.value.byteLength;
        if (count === 16 || size > MAX_PROOF_BYTES) throw new Sec1cTransportRejected();
        chunks.push(part.value);
      }
    } finally {
      if (!complete) void reader.cancel().catch(() => {});
      try { reader.releaseLock(); } catch { /* An abandoned timed-out read can still own the stream. */ }
    }
    if (!complete) throw new Sec1cTransportRejected();
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const part of chunks) { bytes.set(part, at); at += part.byteLength; }
    try {
      const proof = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      if (!proof || typeof proof !== 'object' || Array.isArray(proof)
        || Object.keys(proof).sort().join(',') !==
          'challenge,ciphertext,expiresAtMs,format,iv,session,tag'
        || proof.format !== 'thelogbook-sec1c-proof-v1'
        || proof.session !== signedChallenge?.session
        || proof.challenge !== signedChallenge?.challenge
        || proof.expiresAtMs !== signedChallenge?.expiresAtMs) {
        throw new Sec1cTransportRejected();
      }
      return proof;
    } finally { bytes.fill(0); }
  } catch { throw new Sec1cTransportRejected(); }
}
