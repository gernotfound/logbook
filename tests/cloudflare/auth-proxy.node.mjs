import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import handler from '../../cloudflare/auth-proxy.mjs';
import { PUBLIC_D1_ROUTES } from '../../cloudflare/public-d1-route-list.mjs';
import { CANDIDATE_API_ROUTE_PATHS, candidateApiRoutePolicy } from '../../cloudflare/api-route-policy.mjs';

const ORIGIN = 'https://thelogbook.me';
const req = (path, init) => new Request(ORIGIN + path, init);
const TEST_UID = 'k_' + 'a'.repeat(43);
const TEST_HASH = createHash('sha256').update(TEST_UID).digest('hex');
const futureExpiry = () => new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
const authorizedSession = () => Response.json({
  authenticated: true, uid: TEST_UID, emailVerified: true,
  fenceEpoch: 1, healthConsentRevision: 0,
}, { headers: { 'Cache-Control': 'no-store' } });

void test('retired Firebase Hosting helpers and all other unsupported URLs never reach an upstream', async () => {
  const savedFetch = globalThis.fetch;
  globalThis.fetch = () => { throw Error('external Firebase network fetch attempted'); };
  const calls = [];
  const env = { APP_ORIGIN: ORIGIN, KINDE_HTTP: { async fetch(request) {
    calls.push(request);
    throw Error('Kinde service must not see Firebase helpers');
  } } };
  try {
    for (const path of [
      '/__/auth', '/__/auth/', '/__/auth/iframe', '/__/auth/handler?code=synthetic',
      '/__/authx/iframe', '/__/unrelated', '/v1/sync/unknown',
      '/v1/cloud-key/unknown', '/v1/auth/logout', '/api/auth/kinde/unknown', '/api/auth/session/extra',
      '/assets/missing.js',
    ]) {
      const response = await handler.fetch(req(path), env);
      assert.equal(response.status, 404, path);
      assert.equal(response.headers.get('cache-control'), 'no-store');
    }
    assert.equal(calls.length, 0);
  } finally {
    globalThis.fetch = savedFetch;
  }
});

void test('public Worker code and routing configuration contain no retired Firebase helper proxy', () => {
  const source = readFileSync(new URL('../../cloudflare/auth-proxy.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /firebaseapp\.com|AUTH_UPSTREAM|fetch\(\s*AUTH_UPSTREAM/);
  const config = JSON.parse(readFileSync(new URL('../../cloudflare/wrangler.jsonc', import.meta.url), 'utf8'));
  assert.ok(config.assets.run_worker_first.every(route => !route.startsWith('/__/')));
  assert.deepEqual(config.assets.run_worker_first, [
    '/api/auth/kinde/start', '/api/auth/kinde/callback',
    '/api/auth/session', '/api/auth/logout', ...PUBLIC_D1_ROUTES,
  ]);
  assert.equal(config.vars.D1_GATEWAY_ENABLED, 'enabled');
  assert.equal(config.vars.D1_TEST_EXPIRES_AT, '2026-12-02T00:00:00Z');
  assert.equal('D1_TEST_OWNER_SHA256' in config.vars, false);
  assert.deepEqual([...PUBLIC_D1_ROUTES].sort(), CANDIDATE_API_ROUTE_PATHS
    .filter(path => candidateApiRoutePolicy(path)?.public).sort());
});

void test('public Worker sends only enumerated D1 POSTs to the private binding', async () => {
  const calls = [];
  const preflights = [];
  const env = {
    APP_ORIGIN: ORIGIN,
    D1_GATEWAY_ENABLED: 'enabled',
    D1_TEST_OWNER_SHA256: TEST_HASH,
    D1_TEST_EXPIRES_AT: futureExpiry(),
    KINDE_HTTP: { async fetch(request) {
      preflights.push(request);
      return authorizedSession();
    } },
    D1_API: { async fetch(request) {
      calls.push(request);
      return Response.json({ error: 'not-signed-in' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
    } },
  };
  for (const path of PUBLIC_D1_ROUTES) {
    const response = await handler.fetch(req(path, {
      method: 'POST', headers: { Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin',
        Cookie: '__Host-logbook_session=synthetic', 'x-csrf-token': 'synthetic',
        Authorization: 'Bearer never-forward', 'cf-connecting-ip': '203.0.113.10' },
    }), env);
    assert.equal(response.status, 401, path);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
  assert.equal(calls.length, PUBLIC_D1_ROUTES.length);
  assert.equal(preflights.length, PUBLIC_D1_ROUTES.length);
  for (const request of preflights) {
    assert.equal(request.url, ORIGIN + '/api/auth/session');
    assert.equal(request.method, 'POST');
    assert.equal(request.redirect, 'manual');
    assert.equal(request.headers.get('origin'), ORIGIN);
    assert.equal(request.headers.get('sec-fetch-site'), 'same-origin');
    assert.equal(request.headers.get('x-logbook-owner-preflight'), '1');
    assert.equal(request.headers.get('cookie'), '__Host-logbook_session=synthetic');
    assert.equal(request.headers.has('authorization'), false);
    assert.equal(request.headers.has('x-csrf-token'), false);
  }
  for (const request of calls) {
    assert.equal(request.method, 'POST');
    assert.equal(request.redirect, 'manual');
    assert.equal(request.headers.get('cookie'), '__Host-logbook_session=synthetic');
    assert.equal(request.headers.get('x-csrf-token'), 'synthetic');
    assert.equal(request.headers.has('authorization'), false);
    assert.equal(request.headers.has('cf-connecting-ip'), false);
  }
  assert.equal((await handler.fetch(req('/v1/auth/logout', { method: 'POST', headers: { Origin: ORIGIN } }), env)).status, 404);
  assert.equal((await handler.fetch(req('/v1/sync/control', { method: 'GET' }), env)).status, 404);
  assert.equal((await handler.fetch(req('/v1/sync/control', {
    method: 'POST', headers: { Origin: 'https://attacker.invalid' },
  }), env)).status, 403);
  assert.equal(calls.length, PUBLIC_D1_ROUTES.length);
  assert.equal(preflights.length, PUBLIC_D1_ROUTES.length);
  assert.equal((await handler.fetch(req('/v1/sync/control', {
    method: 'POST', headers: { Origin: ORIGIN },
  }), { APP_ORIGIN: ORIGIN, D1_GATEWAY_ENABLED: 'enabled', KINDE_HTTP: env.KINDE_HTTP })).status, 503);
});

void test('controlled D1 activation rejects missing, expired, unverified or mismatched test identity', async () => {
  let d1Calls = 0;
  let identityCalls = 0;
  let status = authorizedSession;
  const base = {
    APP_ORIGIN: ORIGIN,
    D1_GATEWAY_ENABLED: 'enabled',
    D1_TEST_OWNER_SHA256: TEST_HASH,
    D1_TEST_EXPIRES_AT: futureExpiry(),
    KINDE_HTTP: { fetch: async () => { identityCalls++; return status(); } },
    D1_API: { fetch: async () => { d1Calls++; return new Response(null, {
      status: 204, headers: { 'Cache-Control': 'no-store' },
    }); } },
  };
  const request = () => req('/v1/consent/status', {
    method: 'POST', headers: { Origin: ORIGIN, Cookie: 'synthetic' },
  });
  const deniedCases = [
    { ...base, D1_TEST_OWNER_SHA256: undefined },
    { ...base, D1_TEST_OWNER_SHA256: 'not-a-hash' },
    { ...base, D1_TEST_OWNER_SHA256: '0'.repeat(64) },
    { ...base, D1_TEST_EXPIRES_AT: undefined },
    { ...base, D1_TEST_EXPIRES_AT: '2026-11-31T00:00:00Z' },
    { ...base, D1_TEST_EXPIRES_AT: '2026-12-01T24:00:00Z' },
    { ...base, D1_TEST_EXPIRES_AT: new Date(Date.now() - 1_000).toISOString().replace(/\.\d{3}Z$/, 'Z') },
    { ...base, D1_TEST_EXPIRES_AT: new Date(Date.now() + 8 * 86_400_000).toISOString().replace(/\.\d{3}Z$/, 'Z') },
  ];
  for (const env of deniedCases) {
    const response = await handler.fetch(request(), env);
    assert.equal(response.status, 404);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
  assert.equal(d1Calls, 0);

  for (const upstream of [
    () => Response.json({ error: 'unauthorized' }, { status: 401, headers: { 'Cache-Control': 'no-store' } }),
    () => Response.json({ authenticated: true, uid: TEST_UID, emailVerified: false, fenceEpoch: 1, healthConsentRevision: 0 }, { headers: { 'Cache-Control': 'no-store' } }),
    () => Response.json({ authenticated: true, uid: 'k_' + 'b'.repeat(43), emailVerified: true, fenceEpoch: 1, healthConsentRevision: 0 }, { headers: { 'Cache-Control': 'no-store' } }),
    () => Response.json({ authenticated: true, uid: TEST_UID, emailVerified: true, fenceEpoch: 1, healthConsentRevision: 0 }),
    () => Response.json({ authenticated: true, uid: TEST_UID, emailVerified: true, fenceEpoch: 1, healthConsentRevision: 0 }, { headers: { 'Cache-Control': 'no-store', 'Set-Cookie': 'unsafe=1' } }),
    () => { throw new Error('Kinde unavailable'); },
  ]) {
    status = upstream;
    assert.equal((await handler.fetch(request(), base)).status, 404);
  }
  assert.equal(d1Calls, 0);
  assert.ok(identityCalls > 0);
  status = authorizedSession;
  assert.equal((await handler.fetch(request(), base)).status, 204);
  assert.equal(d1Calls, 1);
});

void test('enabled D1 gateway conceals every wrong-method route without Kinde or D1 work', async () => {
  let upstreamCalls = 0;
  const forbiddenUpstream = { fetch: async () => { upstreamCalls++; throw Error('unexpected private call'); } };
  const env = {
    APP_ORIGIN: ORIGIN, D1_GATEWAY_ENABLED: 'enabled',
    D1_TEST_OWNER_SHA256: TEST_HASH, D1_TEST_EXPIRES_AT: futureExpiry(),
    KINDE_HTTP: forbiddenUpstream, D1_API: forbiddenUpstream,
  };
  for (const path of PUBLIC_D1_ROUTES) {
    for (const method of ['GET', 'HEAD', 'OPTIONS', 'DELETE']) {
      const response = await handler.fetch(req(path, { method }), env);
      assert.equal(response.status, 404, `${method} ${path}`);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(response.headers.has('location'), false);
    }
  }
  assert.equal(upstreamCalls, 0);
});

void test('deployed default denies every D1 route before reaching a private binding', async () => {
  let forwarded = 0;
  const backend = { fetch: async () => { forwarded++; return new Response(null, {
    status: 204, headers: { 'Cache-Control': 'no-store' },
  }); } };
  for (const flag of [undefined, 'disabled', 'true', 'Enabled']) {
    for (const path of PUBLIC_D1_ROUTES) {
      const response = await handler.fetch(req(path, {
        method: 'POST', headers: { Origin: ORIGIN },
      }), { APP_ORIGIN: ORIGIN, D1_GATEWAY_ENABLED: flag, D1_API: backend });
      assert.equal(response.status, 404, path + ' flag=' + flag);
      assert.equal(response.headers.get('cache-control'), 'no-store');
    }
  }
  assert.equal(forwarded, 0);
});

void test('Kinde OAuth is still forwarded solely over private binding with no external fetch', async () => {
  let count = 0;
  const env = { APP_ORIGIN: ORIGIN, KINDE_HTTP: {
    async fetch(request) {
      count++;
      assert.equal(request.url, ORIGIN + '/api/auth/kinde/start');
      assert.equal(request.method, 'POST');
      assert.equal(request.headers.get('authorization'), null);
      assert.equal(request.headers.get('x-original-route'), null);
      return new Response(null, {
        status: 303, headers: {
          'Location': 'https://thelogbook.kinde.com/oauth2/auth',
          'Cache-Control': 'no-store',
        },
      });
    },
  } };
  const response = await handler.fetch(req('/api/auth/kinde/start', {
    method: 'POST', headers: {
      Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin',
      Authorization: 'Bearer attacker', 'X-Original-Route': '/v1/consent/status',
    },
  }), env);
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), 'https://thelogbook.kinde.com/oauth2/auth');
  assert.equal(count, 1);
  assert.equal((await handler.fetch(req('/api/auth/kinde/start'), env)).status, 405);
  assert.equal((await handler.fetch(req('/api/auth/kinde/start', {
    method: 'POST', headers: { Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin' },
  }), { APP_ORIGIN: ORIGIN })).status, 503);
});

void test('session failures propagate without fallback to a third-party provider', async () => {
  const env = { APP_ORIGIN: ORIGIN, KINDE_HTTP: { fetch: async () => Response.json({
    error: 'not-signed-in',
  }, { status: 401, headers: { 'Cache-Control': 'no-store' } }) } };
  const response = await handler.fetch(req('/api/auth/session', {
    method: 'POST', headers: { Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin' },
  }), env);
  assert.equal(response.status, 401);
  assert.equal(response.headers.get('cache-control'), 'no-store');
});
