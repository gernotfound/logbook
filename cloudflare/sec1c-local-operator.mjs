// The only ingress to this caller is Wrangler's loopback-bound local dev server.
// Cloudflare receives the signed challenge solely over a remote service binding.
import { requestSec1cOverBinding } from './sec1c-private-service-caller.mjs';

const PATH = '/__internal/sec1c/local-proof';
const MAX_BYTES = 1024;

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      if (request.method !== 'POST' || url.hostname !== '127.0.0.1'
        || url.pathname !== PATH || url.search !== ''
        || request.headers.get('content-type') !== 'application/json'
        || request.headers.has('origin') || request.headers.has('cookie')
        || request.headers.has('authorization')
        || !env?.SEC1C_API?.fetch) throw Error('rejected');
      const declared = request.headers.get('content-length');
      if (declared !== null && (!/^\d+$/.test(declared)
        || Number(declared) > MAX_BYTES)) throw Error('rejected');
      if (!request.body) throw Error('rejected');
      const reader = request.body.getReader();
      let complete = false;
      const chunks = [];
      let size = 0;
      try {
        for (let count = 0; count <= 16; count++) {
          const part = await reader.read();
          if (part.done) { complete = true; break; }
          size += part.value.byteLength;
          if (count === 16 || size > MAX_BYTES) throw Error('rejected');
          chunks.push(part.value);
        }
      } finally {
        if (!complete) void reader.cancel().catch(() => {});
        try { reader.releaseLock(); } catch { /* A cancelled stream may retain its lock. */ }
      }
      if (!complete) throw Error('rejected');
      const bytes = new Uint8Array(size);
      let challenge;
      try {
        let offset = 0;
        for (const part of chunks) { bytes.set(part, offset); offset += part.byteLength; }
        challenge = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } finally { bytes.fill(0); }
      const proof = await requestSec1cOverBinding(env.SEC1C_API, challenge);
      return Response.json(proof, { headers: {
        'cache-control': 'no-store', 'pragma': 'no-cache',
        'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
      } });
    } catch {
      return new Response(null, { status: 404, headers: { 'cache-control': 'no-store' } });
    }
  },
};
