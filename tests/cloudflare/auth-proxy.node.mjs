import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import handler from '../../cloudflare/auth-proxy.mjs';
import { PUBLIC_D1_ROUTES } from '../../cloudflare/public-d1-route-list.mjs';
import { CANDIDATE_API_ROUTE_PATHS, candidateApiRoutePolicy } from '../../cloudflare/api-route-policy.mjs';

const ORIGIN = 'https://thelogbook.me';
const req = (path, init) => new Request(ORIGIN + path, init);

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
    '/api/auth/kinde/start', '/api/auth/kinde/register', '/api/auth/kinde/callback',
    '/api/auth/kinde/transfer/status',
    '/api/auth/kinde/deletion/start', '/api/auth/kinde/deletion/callback',
    '/api/auth/kinde/deletion/status',
    '/api/auth/kinde/deletion/event',
    '/api/auth/session', '/api/auth/logout', ...PUBLIC_D1_ROUTES,
  ]);
  assert.deepEqual(config.vars, { APP_ORIGIN: ORIGIN });
  assert.deepEqual([...PUBLIC_D1_ROUTES].sort(), CANDIDATE_API_ROUTE_PATHS
    .filter(path => candidateApiRoutePolicy(path)?.public).sort());
});

void test('retired test gateway denies all D1 URLs regardless of method, session or injected legacy flags', async () => {
  let upstreamCalls = 0;
  const forbiddenUpstream = { fetch: async () => { upstreamCalls++; throw Error('unexpected private call'); } };
  const env = {
    APP_ORIGIN: ORIGIN, D1_GATEWAY_ENABLED: 'enabled',
    D1_TEST_OWNER_SHA256: '0'.repeat(64), D1_TEST_EXPIRES_AT: '2099-12-31T23:59:59Z',
    KINDE_HTTP: forbiddenUpstream, D1_API: forbiddenUpstream,
  };
  for (const path of PUBLIC_D1_ROUTES) {
    for (const method of ['POST', 'GET', 'HEAD', 'OPTIONS', 'DELETE']) {
      const response = await handler.fetch(req(path, { method,
        headers: { Origin: ORIGIN, Cookie: '__Host-logbook_session=synthetic' } }), env);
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
  for (const flag of [undefined, 'disabled', 'true', 'Enabled', 'enabled']) {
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

void test('new signup route is private, method-bound and identical to login CSRF constraints', async () => {
  const seen = [];
  const env = { APP_ORIGIN: ORIGIN, KINDE_HTTP: { fetch: async request => {
    seen.push(request);
    return new Response(null, { status: 303, headers: {
      'Location': 'https://thelogbook.kinde.com/oauth2/auth', 'Cache-Control': 'no-store',
    } });
  } } };
  assert.equal((await handler.fetch(req('/api/auth/kinde/register', {
    method: 'POST', headers: { Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin' },
  }), env)).status, 303);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, ORIGIN + '/api/auth/kinde/register');
  assert.equal((await handler.fetch(req('/api/auth/kinde/register'), env)).status, 405);
  assert.equal((await handler.fetch(req('/api/auth/kinde/register', {
    method: 'POST', headers: { Origin: 'https://evil.invalid' },
  }), env)).status, 403);
  assert.equal(seen.length, 1);
});

void test('session failures propagate without fallback to a third-party provider', async () => {
  const env = { APP_ORIGIN: ORIGIN, SESSION_RATE_LIMITER: { limit: async () => ({ success: true }) },
    KINDE_HTTP: { fetch: async () => Response.json({
    error: 'not-signed-in',
  }, { status: 401, headers: { 'Cache-Control': 'no-store' } }) } };
  const response = await handler.fetch(req('/api/auth/session', {
    method: 'POST', headers: { Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin' },
  }), env);
  assert.equal(response.status, 401);
  assert.equal(response.headers.get('cache-control'), 'no-store');
});
