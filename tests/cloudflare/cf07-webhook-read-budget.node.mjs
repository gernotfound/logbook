import assert from 'node:assert/strict';
import test from 'node:test';
import frontend from '../../cloudflare/auth-proxy.mjs';
import { createKindeHttpHandler } from '../../cloudflare/auth/kinde-http-worker.mjs';
import { fetchPrivateAuthGate } from '../../cloudflare/auth/private-auth-gate-response.mjs';
import apiWorker from './retired-document-api-fixture.mjs';
import { acceptKindeDeletionWebhook } from '../../cloudflare/auth/kinde-deletion-webhook.mjs';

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


const AUTH_GATE_REQUEST = 'https://auth-gate.internal/__internal/authorize';

function authGateRequest() {
  return new Request(AUTH_GATE_REQUEST, { method: 'POST' });
}

void test('CF-07: private AuthGate accepts a valid fragmented JSON response', async () => {
  const claims = { authenticated: true, uid: 'synthetic', rateGatePassed: true };
  const bytes = new TextEncoder().encode(JSON.stringify(claims));
  const body = new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
      controller.close();
    },
  });
  const result = await fetchPrivateAuthGate({ async fetch() {
    return new Response(body, { status: 200 });
  } }, authGateRequest());
  assert.equal(result.status, 200);
  assert.deepEqual(result.claims, claims);
});

void test('CF-07: AuthGate preserves status and never parses an unauthorized body', async () => {
  let cancelled = 0;
  const body = new ReadableStream({
    cancel() { cancelled++; return new Promise(() => {}); },
  });
  const result = await fetchPrivateAuthGate({ async fetch() {
    return new Response(body, { status: 429 });
  } }, authGateRequest());
  assert.deepEqual(result, { status: 429, claims: null });
  assert.equal(cancelled, 1, 'a rejected upstream body is discarded without waiting for cancel');
});

void test('CF-07: AuthGate rejects oversized, malformed and non-UTF8 claims without accepting an identity', async () => {
  const cases = [
    new Response('{}', { headers: { 'content-length': '4097' } }),
    new Response('{}', { headers: { 'content-length': 'unknown' } }),
    new Response('x'.repeat(4097)),
    new Response(new Uint8Array([0xff, 0xfe])),
    new Response('{not json}'),
  ];
  for (const response of cases) {
    await assert.rejects(
      fetchPrivateAuthGate({ async fetch() { return response; } }, authGateRequest()),
      'an invalid AuthGate response cannot become a grant',
    );
  }
});

void test('CF-07: AuthGate endless zero-length chunks cannot starve the total timer', async () => {
  let cancellations = 0;
  const body = new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(0)); },
    cancel() { cancellations++; return new Promise(() => {}); },
  }, { highWaterMark: 0 });
  const started = Date.now();
  await assert.rejects(fetchPrivateAuthGate({ async fetch() {
    return new Response(body);
  } }, authGateRequest()), /auth-gate-too-many-chunks/);
  assert.ok(Date.now() - started < 1500);
  assert.equal(cancellations, 1);
});

void test('CF-07: AuthGate body idle timeout does not await a stuck cancellation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let notifyPull;
  let cancellations = 0;
  const pulling = new Promise(resolve => { notifyPull = resolve; });
  const body = new ReadableStream({
    pull() {
      notifyPull();
      return new Promise(() => {});
    },
    cancel() {
      cancellations++;
      return new Promise(() => {});
    },
  }, { highWaterMark: 0 });
  const pending = fetchPrivateAuthGate({ async fetch() {
    return new Response(body);
  } }, authGateRequest());
  await pulling;
  t.mock.timers.tick(2_000);
  await assert.rejects(pending, /auth-gate-read-timeout/);
  assert.equal(cancellations, 1);
  assert.equal(body.locked, false);
});

void test('CF-07: stalled AuthGate response headers are subject to a total deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let aborted = false;
  const pending = fetchPrivateAuthGate({ async fetch(request) {
    request.signal.addEventListener('abort', () => { aborted = true; });
    return new Promise(() => {});
  } }, authGateRequest());
  t.mock.timers.tick(10_000);
  await assert.rejects(pending, /auth-gate-unavailable/);
  assert.equal(aborted, true);
});

void test('CF-07: AuthGate does not start a private exchange after caller cancellation', async () => {
  const disconnect = new AbortController();
  disconnect.abort();
  let requests = 0;
  await assert.rejects(
    fetchPrivateAuthGate({ fetch() {
      requests++;
      return Promise.resolve(new Response('{}'));
    } }, new Request(AUTH_GATE_REQUEST, { method: 'POST', signal: disconnect.signal })),
    /auth-gate-unavailable/,
  );
  assert.equal(requests, 0, 'an abandoned request cannot consume private AuthGate quota');
});

void test('CF-07: caller cancellation interrupts stalled private AuthGate headers', async () => {
  const disconnect = new AbortController();
  let enter;
  const entered = new Promise(resolve => { enter = resolve; });
  let aborted = 0;
  const pending = fetchPrivateAuthGate({ fetch(request) {
    request.signal.addEventListener('abort', () => { aborted++; }, { once: true });
    enter();
    return new Promise(() => {}); // The private binding ignores cancellation.
  } }, new Request(AUTH_GATE_REQUEST, { method: 'POST', signal: disconnect.signal }));
  await entered;
  const started = Date.now();
  disconnect.abort();
  await assert.rejects(pending, /auth-gate-unavailable/);
  assert.ok(Date.now() - started < 1500, 'do not wait for the ten-second AuthGate timeout');
  assert.equal(aborted, 1, 'abort the underlying service request');
});

void test('CF-07: caller cancellation interrupts a stalled private claims body', async () => {
  const disconnect = new AbortController();
  let notifyPull;
  let cancellations = 0;
  const pulling = new Promise(resolve => { notifyPull = resolve; });
  const body = new ReadableStream({
    pull() {
      notifyPull();
      return new Promise(() => {});
    },
    cancel() {
      cancellations++;
      return new Promise(() => {});
    },
  }, { highWaterMark: 0 });
  const pending = fetchPrivateAuthGate({ async fetch() {
    return new Response(body, { status: 200 });
  } }, new Request(AUTH_GATE_REQUEST, { method: 'POST', signal: disconnect.signal }));
  await pulling;
  const started = Date.now();
  disconnect.abort();
  await assert.rejects(pending, /auth-gate-read-timeout/);
  assert.ok(Date.now() - started < 1500, 'do not wait for the idle body deadline');
  assert.equal(cancellations, 1, 'best-effort cancellation must not block');
  assert.equal(body.locked, false);
});

void test('CF-07: private API aborts its AuthGate exchange when the client disconnects', async () => {
  const disconnect = new AbortController();
  let enter;
  const entered = new Promise(resolve => { enter = resolve; });
  let aborts = 0;
  let databaseCalls = 0;
  const env = {
    API_ORIGIN: ORIGIN,
    DB: {
      prepare() { databaseCalls++; throw new Error('D1 must remain untouched'); },
      batch() { databaseCalls++; throw new Error('D1 must remain untouched'); },
    },
    AUTH_GATE: { fetch(request) {
      request.signal.addEventListener('abort', () => { aborts++; }, { once: true });
      enter();
      return new Promise(() => {}); // The private fetch ignores its signal.
    } },
  };
  const pending = apiWorker.fetch(new Request(ORIGIN + '/v1/sync/control', {
    method: 'POST',
    headers: { origin: ORIGIN, 'content-type': 'application/json' },
    body: '{}',
    signal: disconnect.signal,
  }), env);
  await entered;
  const started = Date.now();
  disconnect.abort();
  const response = await pending;
  assert.equal(response.status, 503, 'no successful authorization after disconnect');
  assert.ok(Date.now() - started < 1500);
  assert.equal(aborts, 1, 'the original signal reached the nested private fetch');
  assert.equal(databaseCalls, 0, 'authorization did not reach business D1');
});

void test('CF-07: oversized AuthGate claims fail closed across public session and private API', async () => {
  const handler = createKindeHttpHandler();
  const gate = { async fetch() {
    return new Response('x'.repeat(4097), { status: 200 });
  } };
  const privateEnv = { APP_ORIGIN: ORIGIN, AUTH_GATE: gate };
  const gateway = {
    APP_ORIGIN: ORIGIN,
    SESSION_RATE_LIMITER: { limit: async () => ({ success: true }) },
    KINDE_HTTP: { fetch: request => handler(request, privateEnv) },
  };
  const session = await frontend.fetch(new Request(ORIGIN + '/api/auth/session', {
    method: 'POST', headers: { origin: ORIGIN, 'sec-fetch-site': 'same-origin' },
  }), gateway);
  assert.equal(session.status, 503);
  assert.deepEqual(await session.json(), { error: 'unavailable' });

  let d1Touches = 0;
  const data = await apiWorker.fetch(new Request(ORIGIN + '/v1/sync/control', {
    method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' },
    body: '{}',
  }), {
    API_ORIGIN: ORIGIN, AUTH_GATE: gate,
    DB: {
      prepare() { d1Touches++; throw new Error('D1 must not be used'); },
      batch() { d1Touches++; throw new Error('D1 must not be used'); },
    },
  });
  assert.equal(data.status, 503);
  assert.deepEqual(await data.json(), { error: 'auth-unavailable' });
  assert.equal(d1Touches, 0);
});

void test('CF-07: partial or unexpected 2xx AuthGate status cannot grant a session', async () => {
  const validClaims = {
    authenticated: true, rateGatePassed: true,
    uid: 'k_' + 'a'.repeat(43), emailVerified: true, fenceEpoch: 1,
    healthConsentRevision: 0, sessionHash: 'b'.repeat(64),
  };
  for (const status of [201, 202, 206]) {
    const gate = { async fetch() { return Response.json(validClaims, { status }); } };
    await assert.rejects(fetchPrivateAuthGate(gate, authGateRequest()),
      /auth-gate-unexpected-success-status/);
    const handler = createKindeHttpHandler();
    const publicResponse = await frontend.fetch(new Request(ORIGIN + '/api/auth/session', {
      method: 'POST', headers: { origin: ORIGIN, 'sec-fetch-site': 'same-origin' },
    }), {
      APP_ORIGIN: ORIGIN, SESSION_RATE_LIMITER: { limit: async () => ({ success: true }) },
      KINDE_HTTP: {
        fetch: request => handler(request, { APP_ORIGIN: ORIGIN, AUTH_GATE: gate }),
      },
    });
    assert.equal(publicResponse.status, 503, 'unexpected 2xx cannot be authenticated');
    assert.deepEqual(await publicResponse.json(), { error: 'unavailable' });
  }
});

void test('CF-07: AuthGate accepts exactly 256 data chunks and rejects the 257th', async () => {
  const validClaims = { authenticated: true, rateGatePassed: true, uid: 'synthetic' };
  const encoded = new TextEncoder().encode(JSON.stringify(validClaims));
  const service = count => ({ async fetch() {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(encoded);
        for (let index = 1; index < count; index += 1) {
          controller.enqueue(new Uint8Array(0));
        }
        controller.close();
      },
    });
    return new Response(body, { status: 200 });
  } });
  assert.deepEqual((await fetchPrivateAuthGate(service(256), authGateRequest())).claims,
    validClaims, 'the EOF after 256 chunks is not a 257th data chunk');
  await assert.rejects(fetchPrivateAuthGate(service(257), authGateRequest()),
    /auth-gate-too-many-chunks/);
});


void test('CF-07: signed webhook consumes 256 chunks plus EOF, but rejects a 257th without verifying', async () => {
  const jwt = [
    Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'synthetic' })).toString('base64url'),
    Buffer.from(JSON.stringify({ type: 'user.deleted' })).toString('base64url'),
    Buffer.from('signature').toString('base64url'),
  ].join('.');
  const invoke = async dataChunks => {
    let verifications = 0;
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(jwt));
        for (let i = 1; i < dataChunks; i++) controller.enqueue(new Uint8Array(0));
        controller.close();
      },
    });
    const response = await acceptKindeDeletionWebhook(new Request(WEBHOOK, {
      method: 'POST', headers: { 'content-type': 'application/jwt' },
      body, duplex: 'half',
    }), { withSession() { throw new Error('invalid JWT must not reach D1'); } },
    'https://synthetic-tenant.kinde.com', async () => {
      verifications++;
      throw new Error('synthetic untrusted signature');
    });
    return { status: response.status, verifications };
  };
  assert.deepEqual(await invoke(256), { status: 400, verifications: 1 });
  assert.deepEqual(await invoke(257), { status: 400, verifications: 0 });
});
