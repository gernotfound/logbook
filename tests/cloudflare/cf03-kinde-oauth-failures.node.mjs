import test from 'node:test';
import assert from 'node:assert/strict';
import { boundedProviderJson } from '../../cloudflare/auth/kinde-oauth-flow.mjs';
import { createKindeOAuthFixture as fixture } from './kinde-oauth-flow-fixture.mjs';

void test('OIDC body reading shares the transport deadline even if a provider stream stalls', async () => {
  const controller = new AbortController();
  let cancellations = 0;
  const stream = new ReadableStream({
    start(writer) { writer.enqueue(new TextEncoder().encode('{"incomplete":')); },
    cancel() { cancellations += 1; },
  });
  const response = new Response(stream, { headers: { 'Content-Type': 'application/json' } });
  const pending = boundedProviderJson(response, controller.signal);
  await Promise.resolve();
  controller.abort();
  await assert.rejects(pending, /kinde-oauth-unavailable/);
  assert.equal(cancellations, 1);
  await assert.rejects(boundedProviderJson(Response.json({ ok: true }), controller.signal),
    /kinde-oauth-unavailable/);

  const valid = await boundedProviderJson(Response.json({ ok: true }), new AbortController().signal);
  assert.deepEqual(valid, { ok: true });
});

void test('OIDC JSON accepts 256 payload fragments but rejects a 257th even when empty', async () => {
  const expected = { p: 'x'.repeat(248) };
  const encoded = new TextEncoder().encode(JSON.stringify(expected));
  assert.equal(encoded.byteLength, 256);
  const fragments = Array.from(encoded, (_, index) => encoded.subarray(index, index + 1));
  function streamed(extra = []) {
    const chunks = [...fragments, ...extra];
    let index = 0;
    let cancelled = false;
    const body = new ReadableStream({
      pull(controller) {
        if (index === chunks.length) controller.close();
        else controller.enqueue(chunks[index++]);
      },
      cancel() { cancelled = true; },
    }, { highWaterMark: 0 });
    return {
      response: new Response(body, { headers: { 'Content-Type': 'application/json' } }),
      stats: () => ({ index, cancelled }),
    };
  }

  const allowed = streamed();
  assert.deepEqual(await boundedProviderJson(allowed.response, new AbortController().signal), expected);
  assert.equal(allowed.stats().index, 256);

  const excess = streamed([new Uint8Array()]);
  await assert.rejects(boundedProviderJson(excess.response, new AbortController().signal),
    /kinde-oauth-unavailable/);
  assert.equal(excess.stats().cancelled, true);
});

void test('provider failure or malformed token response consumes state, never returns cookies', async () => {
  const f = await fixture();
  try {
    f.setStatus(500);
    let a = await f.start();
    assert.equal((await f.oauth.complete(f.db, f.callback(a))).status, 503);
    f.setStatus(200);
    f.setPayload({ access_token: 'invalid', id_token: 'invalid' });
    a = await f.start(a.cookie);
    assert.equal((await f.oauth.complete(f.db, f.callback(a))).status, 503);
    f.setPayload({ access_token: 'x'.repeat(8193), id_token: 'x' });
    a = await f.start(a.cookie);
    assert.equal((await f.oauth.complete(f.db, f.callback(a))).status, 503);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 0);
  } finally { f.close(); }
});

void test('one-use OAuth failures reveal only a bounded phase after browser-state consumption', async () => {
  const f = await fixture();
  try {
    const cases = [
      { phase: 'token-transport', configure: () => f.setTransportFailure(true),
        reset: () => f.setTransportFailure(false) },
      { phase: 'token-response', configure: () => f.setStatus(500),
        reset: () => f.setStatus(200) },
      { phase: 'access-token', configure: () => f.setPayload({
        access_token: 'synthetic.invalid.jwt', id_token: 'synthetic.invalid.jwt',
      }), reset: () => f.setPayload(null) },
    ];
    for (let i = 0; i < cases.length; i += 1) {
      const { phase, configure, reset } = cases[i];
      const attempt = await f.start();
      configure();
      const request = f.callback(attempt, 'synthetic-failure-' + i);
      const response = await f.oauth.complete(f.db, request);
      reset();
      assert.equal(response.status, 503, phase);
      assert.deepEqual(await response.json(), {
        error: 'authentication-unavailable', phase,
      });
      assert.equal(response.headers.get('Cache-Control'), 'no-store');
      assert.equal(response.headers.getSetCookie().length, 0);
      assert.equal((await f.oauth.complete(f.db, request)).status, 400);
    }

    const attempt = await f.start();
    const originalPrepare = f.db.prepare;
    f.db.prepare = function prepare(sql) {
      if (/INSERT INTO auth_sessions/.test(sql)) {
        return { bind: () => ({ first: async () => { throw Error('synthetic D1 session failure'); } }) };
      }
      return originalPrepare.call(this, sql);
    };
    const response = await f.oauth.completeCallback(f.db, f.callback(attempt, 'synthetic-session-failure'));
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      error: 'authentication-unavailable', phase: 'session',
    });
    assert.equal(response.headers.getSetCookie().length, 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 0);
  } finally { f.close(); }
});

void test('login transport deadline has a distinct safe phase and consumes the code once', async t => {
  const f = await fixture();
  try {
    const attempt = await f.start();
    const controller = new AbortController();
    const timeout = t.mock.method(AbortSignal, 'timeout', milliseconds => {
      assert.equal(milliseconds, 10_000);
      return controller.signal;
    });
    let calls = 0;
    const oauth = f.createOAuth({ fetchImpl: async (url, init) => {
      calls += 1;
      assert.equal(url, f.config.issuer + '/oauth2/token');
      assert.equal(init.signal, controller.signal);
      controller.abort(new DOMException('synthetic timeout', 'TimeoutError'));
      throw controller.signal.reason;
    } });
    const callback = f.callback(attempt, 'synthetic-timeout-code');
    const denied = await oauth.complete(f.db, callback);
    assert.equal(denied.status, 503);
    assert.deepEqual(await denied.json(), {
      error: 'authentication-unavailable', phase: 'token-timeout',
    });
    assert.equal(denied.headers.get('x-logbook-auth-failure-phase'), 'token-timeout');
    assert.equal(denied.headers.getSetCookie().length, 0);
    assert.equal((await oauth.complete(f.db, callback)).status, 400);
    assert.equal(calls, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 0);
    timeout.mock.restore();
    const fresh = await f.start();
    assert.equal((await f.oauth.complete(f.db, f.callback(fresh, 'synthetic-fresh-code'))).status, 303);
  } finally { f.close(); }
});

void test('login token body timeout retains the same deadline and cannot issue a session', async t => {
  const f = await fixture();
  try {
    const attempt = await f.start();
    const controller = new AbortController();
    t.mock.method(AbortSignal, 'timeout', milliseconds => {
      assert.equal(milliseconds, 10_000);
      return controller.signal;
    });
    let calls = 0;
    let cancelled = 0;
    const oauth = f.createOAuth({ fetchImpl: async (url, init) => {
      calls += 1;
      assert.equal(init.signal, controller.signal);
      const body = new ReadableStream({
        pull(writer) {
          writer.enqueue(new TextEncoder().encode('{"incomplete":'));
          controller.abort(new DOMException('synthetic body timeout', 'TimeoutError'));
        },
        cancel() { cancelled += 1; },
      }, { highWaterMark: 0 });
      return new Response(body, { headers: { 'content-type': 'application/json' } });
    } });
    const callback = f.callback(attempt, 'synthetic-body-timeout-code');
    const denied = await oauth.complete(f.db, callback);
    assert.equal(denied.status, 503);
    assert.deepEqual(await denied.json(), {
      error: 'authentication-unavailable', phase: 'token-timeout',
    });
    assert.equal(denied.headers.getSetCookie().length, 0);
    assert.equal((await oauth.complete(f.db, callback)).status, 400);
    assert.equal(calls, 1);
    assert.equal(cancelled, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 0);
  } finally { f.close(); }
});

void test('missing or unproven OAuth state never reveals provider or identity diagnostics', async () => {
  const f = await fixture();
  try {
    const attempt = await f.start();
    const unknown = f.callback(attempt);
    const denied = await f.oauth.complete(f.db, new Request(
      unknown.url.replace('state=' + attempt.state, 'state=' + 'A'.repeat(43)),
      { headers: { cookie: attempt.cookie } },
    ));
    assert.equal(denied.status, 400);
    assert.deepEqual(await denied.json(), { error: 'authentication-unavailable' });
    assert.equal(f.calls(), 0);

    const unproven = {
      withSession: () => ({ prepare: () => ({ bind: () => ({
        first: async () => { throw new Error('synthetic primary read outage'); },
      }) }) }),
    };
    const response = await f.oauth.complete(unproven, f.callback(attempt));
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: 'authentication-unavailable' });
    assert.equal(response.headers.getSetCookie().length, 0);
    assert.equal(f.calls(), 0);
  } finally { f.close(); }
});

void test('OAuth token endpoint redirects are rejected without issuing sessions or following Location', async () => {
  const f = await fixture();
  try {
    f.setStatus(302);
    const attempt = await f.start();
    const callback = f.callback(attempt);
    assert.equal((await f.oauth.complete(f.db, callback)).status, 503);
    assert.equal(f.calls(), 1);
    assert.equal((await f.oauth.complete(f.db, callback)).status, 400);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_oauth_attempts').get().n, 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 0);
  } finally { f.close(); }
});

void test('disabled identity cannot be resurrected by a valid new code', async () => {
  const f = await fixture();
  try {
    const a = await f.start();
    assert.equal((await f.oauth.complete(f.db, f.callback(a))).status, 303);
    const b = await f.start(a.cookie);
    f.sqlite.exec("UPDATE auth_principals SET status='deleted', auth_epoch=auth_epoch+1");
    assert.equal((await f.oauth.complete(f.db, f.callback(b, 'good-code-2'))).status, 503);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 1);
    assert.equal(f.sqlite.prepare('SELECT status FROM auth_principals').get().status, 'deleted');
  } finally { f.close(); }
});
