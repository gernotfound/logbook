// UNMOUNTED operator-only candidate. Never add this to public route policy.
import { makeSec1cProof } from './sec1c-kek-proof.mjs';

const PATH = 'https://sec1c-operator.internal/__internal/sec1c/kek-proof';
const MAX_BYTES = 1024;
const MAX_CHUNKS = 16;
const DEADLINE_MS = 2000;
function rejected(status = 404) {
  return new Response(null, { status, headers: { 'cache-control': 'no-store',
    'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' } });
}
async function boundedBody(request) {
  const size = request.headers.get('content-length');
  if (size !== null && (!/^\d+$/.test(size) || Number(size) > MAX_BYTES)) throw Error('rejected');
  if (!request.body) throw Error('rejected');
  const reader = request.body.getReader();
  const bytes = [];
  let length = 0;
  let complete = false;
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Error('rejected')), DEADLINE_MS);
  });
  try {
    for (let count = 0; count <= MAX_CHUNKS; count++) {
      const next = await Promise.race([reader.read(), deadline]);
      if (next.done) { complete = true; break; }
      if (count === MAX_CHUNKS || length + next.value.byteLength > MAX_BYTES) throw Error('rejected');
      bytes.push(next.value);
      length += next.value.byteLength;
    }
    if (!complete) throw Error('rejected');
    const joined = new Uint8Array(length);
    let at = 0;
    for (const part of bytes) { joined.set(part, at); at += part.byteLength; }
    try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(joined)); }
    finally { joined.fill(0); }
  } finally {
    clearTimeout(timer);
    if (!complete) void reader.cancel().catch(() => {});
    try { reader.releaseLock(); } catch { /* Pending read after timeout. */ }
  }
}

export default {
  async fetch(request, env) {
    if (env?.CF05_SEC1C_ENABLED !== 'one-off') return rejected();
    try {
      const url = new URL(request.url);
      if (url.href !== PATH || request.method !== 'POST'
        || request.headers.get('content-type') !== 'application/json'
        || request.headers.has('origin') || request.headers.has('cookie')
        || request.headers.has('authorization')) return rejected();
      const challenge = await boundedBody(request);
      const proof = await makeSec1cProof(challenge, env);
      return Response.json(proof, { status: 200, headers: {
        'cache-control': 'no-store', 'pragma': 'no-cache',
        'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
      } });
    } catch { return rejected(403); }
  },
};
