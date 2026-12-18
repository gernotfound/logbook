import assert from 'node:assert/strict';
import test from 'node:test';
import frontend from '../../cloudflare/auth-proxy.mjs';
import { createKindeHttpHandler } from '../../cloudflare/auth/kinde-http-worker.mjs';
import { boundedProviderJson } from '../../cloudflare/auth/kinde-oauth-flow.mjs';
import apiWorker from './retired-document-api-fixture.mjs';
import { origin, withFixture, makeEnv } from './cf02-documents-fixture.mjs';

function endlessEmptyChunks() {
  let reads = 0;
  let cancellations = 0;
  const body = new ReadableStream({
    pull(controller) { reads++; controller.enqueue(new Uint8Array()); },
    cancel() { cancellations++; return new Promise(() => {}); },
  });
  return { body, counts: () => ({ reads, cancellations }) };
}

void test('CF-07: empty OIDC chunks cannot monopolize the Worker before its abort deadline', async () => {
  const stream = endlessEmptyChunks();
  const response = new Response(stream.body, { headers: { 'Content-Type': 'application/json' } });
  const controller = new AbortController();
  const started = Date.now();
  await assert.rejects(boundedProviderJson(response, controller.signal), /kinde-oauth-unavailable/);
  assert.equal(controller.signal.aborted, false, 'chunk budget, not transport timeout, must stop the stream');
  assert.ok(Date.now() - started < 3000);
  assert.ok(stream.counts().reads >= 256 && stream.counts().reads <= 258);
  assert.equal(stream.counts().cancellations, 1);
});

void test('CF-07: empty signed-webhook chunks reject before signature or D1', async () => {
  const appOrigin = 'https://thelogbook.me';
  const privateEnv = {
    APP_ORIGIN: appOrigin, KINDE_ISSUER: 'https://synthetic-tenant.kinde.com',
    CF06_KINDE_WEBHOOK_ENABLED: 'enabled',
    AUTH_RATE_LIMITER: { async limit() { return { success: true }; } },
    DB: { withSession() { assert.fail('untrusted stream must not reach D1'); } },
  };
  const handler = createKindeHttpHandler();
  const env = { APP_ORIGIN: appOrigin, KINDE_HTTP: { fetch: r => handler(r, privateEnv) } };
  const stream = endlessEmptyChunks();
  const request = new Request(appOrigin + '/api/auth/kinde/deletion/event', {
    method: 'POST', headers: { 'content-type': 'application/jwt' }, body: stream.body, duplex: 'half',
  });
  const started = Date.now();
  const response = await frontend.fetch(request, env);
  assert.equal(response.status, 400);
  assert.ok(Date.now() - started < 3000);
  // One permitted extra EOF probe can trigger another upstream prefetch,
  // but a non-ending stream must still terminate within a finite bound.
  assert.ok(stream.counts().reads <= 260);
  assert.equal(stream.counts().cancellations, 1);
});

void test('CF-07: authenticated D1 API rejects infinite empty chunks without a journal ACK', () => withFixture(async db => {
  const stream = endlessEmptyChunks();
  const response = await apiWorker.fetch(new Request(origin + '/v1/sync/control', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: stream.body, duplex: 'half',
  }), makeEnv(db));
  assert.equal(response.status, 413);
  assert.deepEqual(await response.json(), { error: 'payload-too-large' });
  assert.ok(stream.counts().reads <= 258);
  assert.equal(stream.counts().cancellations, 1);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM sync_receipts').get().n, 0);
  assert.equal(db.sqlite.prepare('SELECT revision FROM sync_state').get().revision, 0);
}));

void test('CF-07: legitimate fragmented 128-byte JSON stays within the API chunk budget', () => withFixture(async db => {
  const data = new TextEncoder().encode('{}'.padEnd(128, ' '));
  let index = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (index === data.length) controller.close();
      else controller.enqueue(data.subarray(index, ++index));
    },
  });
  const response = await apiWorker.fetch(new Request(origin + '/v1/sync/control', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body, duplex: 'half',
  }), makeEnv(db));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).revision, 0);
}));


void test('CF-07: D1 JSON reader accepts exactly its chunk budget plus EOF, but never a 257th data chunk', () => withFixture(async db => {
  for (const dataChunks of [256, 257]) {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{}'));
        for (let i = 1; i < dataChunks; i++) controller.enqueue(new Uint8Array(0));
        controller.close();
      },
    });
    const response = await apiWorker.fetch(new Request(origin + '/v1/sync/control', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
      body, duplex: 'half',
    }), makeEnv(db));
    assert.equal(response.status, dataChunks === 256 ? 200 : 413);
    const received = await response.json();
    if (dataChunks === 256) assert.equal(received.revision, 0);
    else assert.deepEqual(received, { error: 'payload-too-large' });
  }
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM sync_receipts').get().n, 0);
}));
