import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PUBLIC_D1_ROUTES } from '../../cloudflare/public-d1-route-list.mjs';
import { verifyClosedFitnessIngress } from '../../scripts/verify-cloudflare-closed-fitness-routes.mjs';

const origin = 'https://thelogbook.me';
const closed = () => new Response(null, {
  status: 404, headers: { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' },
});

void test('C0/C4 release smoke traverses every reviewed fitness route without credentials or mutations', async () => {
  const calls = [];
  const result = await verifyClosedFitnessIngress({ request: async request => {
    calls.push(request);
    assert.ok(['GET', 'HEAD'].includes(request.method));
    assert.equal(request.credentials, 'omit');
    assert.equal(request.redirect, 'manual');
    assert.equal(request.cache, 'no-store');
    assert.equal(request.body, null);
    assert.equal(request.headers.get('authorization'), null);
    assert.equal(request.headers.get('cookie'), null);
    assert.equal(request.headers.get('x-csrf-token'), null);
    assert.equal(request.headers.get('origin'), null);
    assert.equal(request.headers.get('accept'), 'application/json');
    assert.ok(request.signal);
    return closed();
  } });
  assert.equal(result.outcome, 'anonymous-get-head-closed-only');
  assert.equal(result.operationalReadiness, 'not-attested');
  assert.equal(result.routes, PUBLIC_D1_ROUTES.length);
  assert.deepEqual(result.methods, ['GET', 'HEAD']);
  assert.deepEqual(calls.map(request => [new URL(request.url).pathname, request.method]),
    PUBLIC_D1_ROUTES.flatMap(path => [['GET', 'HEAD'].map(method => [path, method])]).flat());
  assert.ok(calls.every(request => new URL(request.url).origin === origin
    && !new URL(request.url).search));
});

void test('C0/C4 release smoke rejects exposed routes, redirects and ambiguous 404s', async () => {
  const examples = [
    new Response(null, { status: 200, headers: { 'cache-control': 'no-store' } }),
    new Response(null, { status: 405, headers: { 'cache-control': 'no-store' } }),
    new Response(null, { status: 302, headers: { location: '/login', 'cache-control': 'no-store' } }),
    new Response(null, { status: 404, headers: { 'cache-control': 'max-age=300' } }),
    new Response(null, { status: 404, headers: { 'cache-control': 'no-store', 'set-cookie': 'x=1' } }),
    new Response(null, { status: 404, headers: { 'cache-control': 'no-store', location: '/' } }),
  ];
  for (const response of examples) {
    let count = 0;
    await assert.rejects(() => verifyClosedFitnessIngress({
      request: async () => { count++; return response; },
    }));
    assert.equal(count, 1, 'stop on first failed route; do not continue the probe');
  }
  await assert.rejects(() => verifyClosedFitnessIngress({
    request: async () => { throw Error('provider is unreachable'); },
  }), /provider is unreachable/);
});

void test('C0/C4 release smoke cannot be redirected to another domain', async () => {
  let called = false;
  await assert.rejects(() => verifyClosedFitnessIngress({
    origin: 'https://evil.invalid', request: async () => { called = true; return closed(); },
  }), /reviewed production origin/);
  assert.equal(called, false);
});
