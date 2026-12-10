import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyPublicTransport } from '../../scripts/verify-cloudflare-public-transport.mjs';

const httpUrl = 'http://thelogbook.me/about?probe=transport';
const httpsUrl = 'https://thelogbook.me/about?probe=transport';
const redirect = (location = httpsUrl, status = 301) => new Response(null, { status, headers: { location } });
const secure = (policy = 'max-age=2592000', status = 200) =>
  new Response(null, { status, headers: policy === null ? {} : { 'strict-transport-security': policy } });

void test('transport smoke makes two bounded, anonymous requests to the exact reviewed URLs', async () => {
  for (const status of [301, 308]) {
    const calls = [];
    const result = await verifyPublicTransport({ request: async probe => {
      calls.push(probe.url);
      assert.equal(probe.method, 'GET');
      assert.equal(probe.credentials, 'omit');
      assert.equal(probe.cache, 'no-store');
      assert.equal(probe.redirect, 'manual');
      assert.equal(probe.headers.get('authorization'), null);
      assert.equal(probe.headers.get('cookie'), null);
      assert.equal(probe.body, null);
      assert.ok(probe.signal);
      return calls.length === 1 ? redirect(httpsUrl, status) : secure();
    } });
    assert.deepEqual(calls, [httpUrl, httpsUrl]);
    assert.equal(result.outcome, 'http-https-hsts-verified');
  }
});

void test('invalid HTTP response stops before any second request', async () => {
  for (const response of [
    new Response(null, { status: 200 }),
    redirect(httpsUrl, 302),
    redirect('http://thelogbook.me/about?probe=transport'),
    redirect('https://thelogbook.me/about'),
    redirect('https://thelogbook.me/?probe=transport'),
    redirect('https://evil.example/about?probe=transport'),
    new Response(null, { status: 301 }),
  ]) {
    let calls = 0;
    await assert.rejects(verifyPublicTransport({ request: async () => { calls++; return response; } }));
    assert.equal(calls, 1);
  }
});

void test('HTTPS fails closed for missing, downgraded or changed HSTS, redirects and network errors', async () => {
  for (const response of [
    secure(null), secure('max-age=0'), secure('max-age=2591999'),
    secure('max-age=2592000; includeSubDomains'),
    secure('max-age=2592000; preload'),
    secure('max-age=2592000, max-age=0'),
    secure('max-age=2592000; max-age=0'),
    secure('max-age=2592000', 503), redirect(httpsUrl),
  ]) {
    let calls = 0;
    await assert.rejects(verifyPublicTransport({ request: async () => ++calls === 1 ? redirect() : response }));
    assert.equal(calls, 2);
  }
  await assert.rejects(verifyPublicTransport({ request: async () => { throw Error('unreachable'); } }), /unreachable/);
  let calls = 0;
  await assert.rejects(verifyPublicTransport({ request: async () => {
    if (++calls === 1) return redirect();
    throw Error('TLS failure');
  } }), /TLS failure/);
});
