import assert from 'node:assert/strict';
import test from 'node:test';
import { boundedKindeManagementJson } from '../../cloudflare/jobs/kinde-management-json.mjs';

const jsonHeaders = { 'content-type': 'application/json' };

void test('CF-07: an aborted Management response cannot hang on stream read or cancellation', async () => {
  let cancellations = 0;
  const body = new ReadableStream({
    pull() { return new Promise(() => {}); },
    cancel() { cancellations++; return new Promise(() => {}); },
  });
  const started = Date.now();
  const response = new Response(body, { headers: jsonHeaders });
  assert.equal(await boundedKindeManagementJson(response, 8192, AbortSignal.timeout(30)), null);
  assert.ok(Date.now() - started < 1000, 'the reader must respect the outbound request deadline');
  assert.equal(cancellations, 1);
});

void test('CF-07: a too-large declared response does not wait for cancellation', async () => {
  let cancellations = 0;
  const body = new ReadableStream({
    cancel() { cancellations++; return new Promise(() => {}); },
  });
  const response = new Response(body, { headers: { ...jsonHeaders, 'content-length': '9999999' } });
  const started = Date.now();
  assert.equal(await boundedKindeManagementJson(response, 2048, new AbortController().signal), null);
  assert.ok(Date.now() - started < 500);
  assert.equal(cancellations, 1);
});

void test('CF-07: forged small Content-Length cannot evade the actual byte limit', async () => {
  const response = new Response('x'.repeat(4096), {
    headers: { ...jsonHeaders, 'content-length': '1' },
  });
  assert.equal(await boundedKindeManagementJson(response, 2048, new AbortController().signal), null);
});

void test('CF-07: excessive empty chunks terminate without exhausting an invocation', async () => {
  let pulls = 0;
  const response = new Response(new ReadableStream({
    pull(controller) { pulls++; controller.enqueue(new Uint8Array()); },
  }), { headers: jsonHeaders });
  assert.equal(await boundedKindeManagementJson(response, 2048, new AbortController().signal), null);
  assert.ok(pulls <= 258, 'zero-length chunks must consume a finite chunk budget');
});

void test('CF-07: valid bounded JSON succeeds, malformed UTF-8 and redirect do not', async () => {
  const signal = new AbortController().signal;
  const valid = Response.json({ code: 'OK', message: 'Synthetic only' });
  assert.deepEqual(await boundedKindeManagementJson(valid, 2048, signal), {
    code: 'OK', message: 'Synthetic only',
  });
  const invalid = new Response(new Uint8Array([0xff]), { headers: jsonHeaders });
  assert.equal(await boundedKindeManagementJson(invalid, 2048, signal), null);
  const redirect = new Response(null, { status: 302, headers: { location: 'https://other.invalid/' } });
  assert.equal(await boundedKindeManagementJson(redirect, 2048, signal), null);
});


void test('CF-07: Management JSON permits exactly 256 data chunks plus EOF, never 257', async () => {
  const valid = { code: 'OK', message: 'Synthetic only' };
  const makeResponse = count => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(JSON.stringify(valid)));
      for (let index = 1; index < count; index++) controller.enqueue(new Uint8Array(0));
      controller.close();
    },
  }), { headers: jsonHeaders });
  assert.deepEqual(await boundedKindeManagementJson(
    makeResponse(256), 2048, new AbortController().signal,
  ), valid);
  assert.equal(await boundedKindeManagementJson(
    makeResponse(257), 2048, new AbortController().signal,
  ), null);
});
