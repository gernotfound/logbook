import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import frontend from '../../cloudflare/auth-proxy.mjs';
import gate from '../../cloudflare/auth/session-gate.mjs';
import api from '../../cloudflare/api/worker.mjs';
import { fixture, ORIGIN, SESSION, cloudCall, acceptance } from './kinde-http-worker-fixture.mjs';

void test('test-owner archive checks do not exhaust ordinary session or private API rate budgets', async () => {
  const f = await fixture();
  try {
    const login = await f.login();
    const signedIn = await (await f.handler(f.post(SESSION, login.cookie), f.env)).json();
    assert.equal((await cloudCall(f, '/v1/consent/initial', login, acceptance)).status, 200);

    const counts = new Map();
    const limiter = {
      async limit({ key }) {
        const next = (counts.get(key) ?? 0) + 1;
        counts.set(key, next);
        return { success: next <= 60 };
      },
    };
    f.env.AUTH_GATE = { fetch: request => gate.fetch(request, {
      DB: f.db, API_ORIGIN: ORIGIN,
      CONSENT_PRIVACY_VERSION: '1.3.9', CONSENT_TERMS_VERSION: '1.2.5',
      API_RATE_LIMITER: limiter,
    }) };
    const publicEnv = {
      APP_ORIGIN: ORIGIN, D1_GATEWAY_ENABLED: 'enabled',
      D1_TEST_EXPIRES_AT: new Date(Date.now() + 60 * 60 * 1000)
        .toISOString().replace(/\.\d{3}Z$/, 'Z'),
      D1_TEST_OWNER_SHA256: createHash('sha256').update(signedIn.uid).digest('hex'),
      KINDE_HTTP: { fetch: request => f.handler(request, f.env) },
      D1_API: { fetch: request => api.fetch(request, { ...f.env, API_ORIGIN: ORIGIN }) },
    };
    const send = (path, body, extraHeaders = {}) => frontend.fetch(new Request(ORIGIN + path, {
      method: 'POST', headers: {
        origin: ORIGIN, 'sec-fetch-site': 'same-origin', cookie: login.cookie,
        'x-csrf-token': login.csrf,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...extraHeaders,
      }, ...(body ? { body: JSON.stringify(body) } : {}),
    }), publicEnv);

    // A single archive preparation crosses multiple independent trust gates.
    // The public owner preflight must not consume the same finite budget as
    // both client session rechecks and private D1 authorization.
    for (let index = 0; index < 30; index++) {
      assert.equal((await send(SESSION)).status, 200, `session ${index}`);
      const result = await send('/v1/consent/status');
      assert.equal(result.status, 200, `D1 ${index}: ${await result.text()}`);
    }
    assert.equal(counts.size, 3);
    assert.ok([...counts.values()].every(value => value === 30));

    for (let index = 0; index < 30; index++) {
      assert.equal((await send(SESSION)).status, 200);
    }
    assert.equal((await send(SESSION)).status, 429);
    assert.equal((await send(SESSION, null, {
      'x-logbook-owner-preflight': '1',
      'x-private-session-purpose': 'owner-preflight',
    })).status, 429, 'public client headers must not select a private rate bucket');
    assert.equal((await send('/v1/consent/status')).status, 200,
      'exhausting the client session budget must not lock out the D1 owner check');
    assert.equal(counts.size, 3);
    assert.deepEqual([...counts.values()].sort((a, b) => a - b), [31, 31, 62]);
  } finally { f.close(); }
});
