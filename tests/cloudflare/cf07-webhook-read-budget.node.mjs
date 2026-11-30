import assert from 'node:assert/strict';
import test from 'node:test';
import frontend from '../../cloudflare/auth-proxy.mjs';
import { createKindeHttpHandler } from '../../cloudflare/auth/kinde-http-worker.mjs';

const ORIGIN = 'https://thelogbook.me';
const WEBHOOK = ORIGIN + '/api/auth/kinde/deletion/event';

function pipeline() {
  let limited = 0;
  let d1Reads = 0;
  const privateEnv = {
    APP_ORIGIN: ORIGIN,
    KINDE_ISSUER: 'https://synthetic-tenant.kinde.com',
    CF06_KINDE_WEBHOOK_ENABLED: 'enabled',
    AUTH_RATE_LIMITER: { async limit() { limited++; return { success: true }; } },
    DB: { withSession() { d1Reads++; throw new Error('unexpected D1 access'); } },
  };
  const handler = createKindeHttpHandler();
  const env = { APP_ORIGIN: ORIGIN, KINDE_HTTP: { fetch: request => handler(request, privateEnv) } };
  const send = body => frontend.fetch(new Request(WEBHOOK, {
    method: 'POST', headers: { 'content-type': 'application/jwt' }, body, duplex: 'half',
  }), env);
  return { send, counts: () => ({ limited, d1Reads }) };
}

function neverSettlingCancellation(data) {
  let cancellations = 0;
  const body = new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode(data)); },
    cancel() { cancellations++; return new Promise(() => {}); },
  });
  return { body, cancellations: () => cancellations };
}

void test('CF-07: an incomplete webhook body stops at the idle deadline without touching D1', async () => {
  const { send, counts } = pipeline();
  const stream = neverSettlingCancellation('partial.jwt.');
  const started = Date.now();
  const response = await send(stream.body);
  assert.equal(response.status, 503, 'a transient truncated transport must be retryable by Kinde');
  assert.ok(Date.now() - started < 4500, 'stream cancellation must not block the response');
  assert.deepEqual(counts(), { limited: 1, d1Reads: 0 });
  assert.equal(stream.cancellations(), 1);
});

void test('CF-07: oversized chunk without Content-Length rejects even if cancel never resolves', async () => {
  const { send, counts } = pipeline();
  const stream = neverSettlingCancellation('a'.repeat(32 * 1024 + 1));
  const started = Date.now();
  const response = await send(stream.body);
  assert.equal(response.status, 400);
  assert.ok(Date.now() - started < 1500, 'cancellation is always best-effort');
  assert.deepEqual(counts(), { limited: 1, d1Reads: 0 });
  assert.equal(stream.cancellations(), 1);
});

void test('CF-07: continuous slow trickle cannot evade the total body deadline', async () => {
  const { send, counts } = pipeline();
  let timer;
  let cancelled = 0;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array([97]));
      timer = setInterval(() => controller.enqueue(new Uint8Array([97])), 1400);
    },
    cancel() {
      cancelled++;
      clearInterval(timer);
      return new Promise(() => {});
    },
  });
  const started = Date.now();
  try {
    const response = await send(body);
    assert.equal(response.status, 503);
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= 14000 && elapsed < 18000, `total read deadline: ${elapsed} ms`);
    assert.deepEqual(counts(), { limited: 1, d1Reads: 0 });
    assert.equal(cancelled, 1);
  } finally { clearInterval(timer); }
});

void test('CF-07: malformed UTF-8 is rejected before signature verification or D1', async () => {
  const { send, counts } = pipeline();
  const response = await send(new Uint8Array([0xff, 0xfe]));
  assert.equal(response.status, 400);
  assert.deepEqual(counts(), { limited: 1, d1Reads: 0 });
});
