import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { verifySec1cWithNode } from '../../scripts/cf05-sec1c-independent-verifier.mjs';
import { safeEvidence, verifyLockedWrangler } from '../../scripts/run-cf05-sec1c-ceremony.mjs';
import { requestSec1cOverBinding, Sec1cTransportRejected }
  from '../../cloudflare/sec1c-private-service-caller.mjs';
import {
  makeSec1cProof, verifySec1cProof, createLocalSec1cChallenge, prepareLocalSec1cOperator, Sec1cRejected,
} from '../../cloudflare/api/sec1c-kek-proof.mjs';

const nowMs = 1796460000000;
const secret = randomBytes(32).toString('base64');
async function fixture() {
  const signed = await createLocalSec1cChallenge({ nowMs });
  const env = { CLOUD_ACCOUNT_KEK_V1: secret, CF05_SEC1C_ENABLED: 'one-off',
    CF05_SEC1C_OPERATOR_SESSION: signed.request.session,
    CF05_SEC1C_OPERATOR_PUBLIC_KEY: signed.operatorPublicKey,
    CF05_SEC1C_SESSION_EXPIRES_AT_MS: String(nowMs + 300_000) };
  return { ...signed, env };
}
const call = (req, env) => makeSec1cProof(req, env, { nowMs });
const verify = (req, proof, key = secret) => verifySec1cProof(req, proof, key, { nowMs });

void test('SEC-1C proof: independent copy matches; random IV, no key/account information', async () => {
  const { request, env } = await fixture();
  const first = await call(request, env);
  const second = await call(request, env);
  assert.equal(await verify(request, first), true);
  assert.equal(verifySec1cWithNode(request, first, secret), true,
    'independent Node AES-GCM oracle must agree with Worker WebCrypto');
  assert.equal(await verify(request, second), true);
  assert.notEqual(first.iv, second.iv);
  assert.notEqual(first.ciphertext, request.challenge);
  assert.deepEqual(Object.keys(first).sort(),
    ['challenge','ciphertext','expiresAtMs','format','iv','session','tag']);
  assert.equal(JSON.stringify(first).includes(secret), false);
  assert.equal(await verify(request, first, randomBytes(32).toString('base64')), false);
  assert.equal(verifySec1cWithNode(request, first, randomBytes(32).toString('base64')), false);
});

void test('SEC-1C refuses missing operator flag, public key, wrong session, key and signature', async () => {
  const { request, env } = await fixture();
  for (const invalid of [
    { ...env, CF05_SEC1C_ENABLED: undefined },
    { ...env, CF05_SEC1C_ENABLED: 'enabled' },
    { ...env, CF05_SEC1C_SESSION_EXPIRES_AT_MS: undefined },
    { ...env, CF05_SEC1C_SESSION_EXPIRES_AT_MS: String(nowMs - 1) },
    { ...env, CF05_SEC1C_SESSION_EXPIRES_AT_MS: String(nowMs + 600_001) },
    { ...env, CF05_SEC1C_SESSION_EXPIRES_AT_MS: String(nowMs + 15_000) },
    { ...env, CF05_SEC1C_SESSION_EXPIRES_AT_MS: 'not-a-timestamp' },
    { ...env, CF05_SEC1C_OPERATOR_PUBLIC_KEY: undefined },
    { ...env, CF05_SEC1C_OPERATOR_SESSION: randomBytes(32).toString('base64') },
    { ...env, CLOUD_ACCOUNT_KEK_V1: undefined },
    { ...env, CLOUD_ACCOUNT_KEK_V1: randomBytes(20).toString('base64') },
  ]) await assert.rejects(call(request, invalid), Sec1cRejected);
  for (const invalid of [
    { ...request, challenge: randomBytes(32).toString('base64') },
    { ...request, session: randomBytes(32).toString('base64') },
    { ...request, signature: randomBytes(64).toString('base64') },
    { ...request, expiresAtMs: request.expiresAtMs - 1 },
    { ...request, format: 'wrong' },
    { ...request, extra: true },
    { ...request, challenge: 'AA' },
  ]) await assert.rejects(call(invalid, env), Sec1cRejected);
  const other = await fixture();
  await assert.rejects(call(other.request, {
    ...env, CF05_SEC1C_OPERATOR_SESSION: other.request.session,
  }), Sec1cRejected);
});

void test('SEC-1C expires and refuses forged ciphertext, GCM tag, metadata or extra fields', async () => {
  const { request, env } = await fixture();
  const proof = await call(request, env);
  for (const forged of [
    { ...proof, ciphertext: randomBytes(32).toString('base64') },
    { ...proof, tag: randomBytes(16).toString('base64') },
    { ...proof, iv: randomBytes(12).toString('base64') },
    { ...proof, session: randomBytes(32).toString('base64') },
    { ...proof, challenge: randomBytes(32).toString('base64') },
    { ...proof, expiresAtMs: proof.expiresAtMs - 1 },
    { ...proof, plaintext: 'forged' },
    { ...proof, format: 'wrong' },
  ]) {
    assert.equal(await verify(request, forged), false);
    assert.equal(verifySec1cWithNode(request, forged, secret), false);
  }
  assert.equal(await verifySec1cProof(request, proof, secret), true,
    'offline check accepts a valid proof even after its issuance window');
  assert.equal(verifySec1cWithNode(request, proof, secret), true,
    'offline Node oracle can verify a stored proof after expiration');
  await assert.rejects(makeSec1cProof(request, env,
    { nowMs: request.expiresAtMs }), Sec1cRejected);
  await assert.rejects(makeSec1cProof(request, env, { nowMs: nowMs - 1 }), Sec1cRejected);
});

void test('SEC-1C code is not reachable by the deployed API dispatcher or public ingress', () => {
  const api = readFileSync(new URL('../../cloudflare/api/worker.mjs', import.meta.url), 'utf8');
  const publicIngress = readFileSync(new URL('../../cloudflare/auth-proxy.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(api, /sec1c-kek-proof|makeSec1cProof|\/__internal\/sec1c/i);
  assert.doesNotMatch(publicIngress, /sec1c|kek-proof/i);
  assert.doesNotMatch(api, /Sec1cOperator|sec1c-operator-entrypoint/);
  const optIn = readFileSync(new URL('../../cloudflare/api/worker.sec1c.mjs',
    import.meta.url), 'utf8');
  assert.match(optIn, /export \{ default \} from '\.\/worker\.mjs'/);
  assert.match(optIn, /export \{ Sec1cOperator \} from '\.\/sec1c-operator-entrypoint\.mjs'/);
  const entrypoint = readFileSync(new URL('../../cloudflare/api/sec1c-operator-entrypoint.mjs',
    import.meta.url), 'utf8');
  assert.match(entrypoint, /import \{ WorkerEntrypoint \} from 'cloudflare:workers'/);
  assert.match(entrypoint, /export class Sec1cOperator extends WorkerEntrypoint/);
  assert.match(entrypoint, /handler\.fetch\(request, this\.env\)/);
  assert.doesNotMatch(entrypoint, /export default|\broute\b/);
});

void test('SEC-1C operator handler stays disabled, private-only, bounded and fail-closed', async () => {
  const { default: handler } = await import('../../cloudflare/api/sec1c-operator-handler.mjs');
  const { request, env } = await (async () => {
    const signed = await createLocalSec1cChallenge();
    return { request: signed.request, env: {
      CLOUD_ACCOUNT_KEK_V1: secret, CF05_SEC1C_ENABLED: 'one-off',
      CF05_SEC1C_OPERATOR_SESSION: signed.request.session,
      CF05_SEC1C_OPERATOR_PUBLIC_KEY: signed.operatorPublicKey,
      CF05_SEC1C_SESSION_EXPIRES_AT_MS: String(Date.now() + 300_000),
      get DB() { throw Error('SEC-1C must never access D1'); },
      get RECOVERY_DB() { throw Error('SEC-1C must never access Recovery'); },
    } };
  })();
  const url = 'https://sec1c-operator.internal/__internal/sec1c/kek-proof';
  const createRequest = (overrides = {}) => new Request(overrides.url ?? url, {
    method: overrides.method ?? 'POST',
    headers: overrides.headers ?? { 'content-type': 'application/json' },
    ...(overrides.method === 'GET' ? {} : { body: overrides.body ?? JSON.stringify(request) }),
  });
  const denied = await handler.fetch(createRequest(), { CF05_SEC1C_ENABLED: undefined });
  assert.equal(denied.status, 404);
  assert.equal(denied.headers.get('cache-control'), 'no-store');
  const ok = await handler.fetch(createRequest(), env);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.equal(await verifySec1cProof(request, await ok.json(), secret), true);
  for (const altered of [
    { url: 'https://thelogbook.me/__internal/sec1c/kek-proof' },
    { url: url + '?debug=1' },
    { method: 'GET' },
    { headers: { 'content-type': 'application/json', origin: 'https://thelogbook.me' } },
    { headers: { 'content-type': 'application/json', cookie: 'session=fake' } },
    { headers: { 'content-type': 'application/json', authorization: 'Bearer fake' } },
    { headers: { 'content-type': 'text/plain' } },
    { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...request, challenge: 'AA' }) },
    { headers: { 'content-type': 'application/json' }, body: 'x'.repeat(1025) },
  ]) {
    const response = await handler.fetch(createRequest(altered), env);
    assert.ok(response.status === 404 || response.status === 403);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
});

void test('SEC-1C operator session can be provisioned before short-lived challenge issuance', async () => {
  const operator = await prepareLocalSec1cOperator();
  assert.deepEqual(Object.keys(operator).sort(), ['operatorPublicKey','session','signChallenge']);
  const request = await operator.signChallenge({ nowMs: nowMs + 600_000 });
  assert.equal(request.session, operator.session);
  const env = {
    CLOUD_ACCOUNT_KEK_V1: secret, CF05_SEC1C_ENABLED: 'one-off',
    CF05_SEC1C_OPERATOR_SESSION: operator.session,
    CF05_SEC1C_OPERATOR_PUBLIC_KEY: operator.operatorPublicKey,
    CF05_SEC1C_SESSION_EXPIRES_AT_MS: String(nowMs + 900_000),
  };
  const proof = await makeSec1cProof(request, env, { nowMs: nowMs + 600_001 });
  assert.equal(verifySec1cWithNode(request, proof, secret), true);
  await assert.rejects(makeSec1cProof(request, env,
    { nowMs: request.expiresAtMs }), Sec1cRejected);
  await assert.rejects(operator.signChallenge({ nowMs: Number.MAX_SAFE_INTEGER }),
    Sec1cRejected);
});

void test('SEC-1C named service binding caller only forwards a signed challenge', async () => {
  const signed = await createLocalSec1cChallenge();
  const request = signed.request;
  const env = { CLOUD_ACCOUNT_KEK_V1: secret, CF05_SEC1C_ENABLED: 'one-off',
    CF05_SEC1C_OPERATOR_SESSION: request.session,
    CF05_SEC1C_OPERATOR_PUBLIC_KEY: signed.operatorPublicKey,
    CF05_SEC1C_SESSION_EXPIRES_AT_MS: String(Date.now() + 300_000) };
  const { default: handler } = await import('../../cloudflare/api/sec1c-operator-handler.mjs');
  let calls = 0;
  const binding = {
    async fetch(input) {
      calls++;
      assert.equal(input.url, 'https://sec1c-operator.internal/__internal/sec1c/kek-proof');
      assert.equal(input.method, 'POST');
      assert.equal(input.headers.get('authorization'), null);
      assert.equal(input.headers.get('cookie'), null);
      assert.equal(input.headers.get('origin'), null);
      return handler.fetch(input, env);
    },
  };
  const proof = await requestSec1cOverBinding(binding, request);
  assert.equal(calls, 1);
  assert.equal(verifySec1cWithNode(request, proof, secret), true);
  assert.equal(await verifySec1cProof(request, proof, secret), true);
});

void test('SEC-1C private transport fails closed on wrong binding, response or session', async () => {
  const signed = await createLocalSec1cChallenge();
  const request = signed.request;
  const env = { CLOUD_ACCOUNT_KEK_V1: secret, CF05_SEC1C_ENABLED: 'one-off',
    CF05_SEC1C_OPERATOR_SESSION: request.session,
    CF05_SEC1C_OPERATOR_PUBLIC_KEY: signed.operatorPublicKey,
    CF05_SEC1C_SESSION_EXPIRES_AT_MS: String(Date.now() + 300_000) };
  const { default: handler } = await import('../../cloudflare/api/sec1c-operator-handler.mjs');
  const valid = await handler.fetch(new Request(
    'https://sec1c-operator.internal/__internal/sec1c/kek-proof', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
    }), env);
  const proof = await valid.json();
  const response = (body, options) => Response.json(body, {
    headers: { 'cache-control': 'no-store', ...options }, status: 200,
  });
  const denied = [
    null, {}, { fetch: async () => new Response(null, { status: 404 }) },
    { fetch: async () => response(proof, { 'cache-control': 'public' }) },
    { fetch: async () => response({ ...proof, session: 'wrong' }) },
    { fetch: async () => response({ ...proof, extra: true }) },
    { fetch: async () => new Response('x'.repeat(1025), {
      status: 200, headers: { 'content-type': 'application/json',
        'cache-control': 'no-store' },
    }) },
  ];
  for (const binding of denied) {
    await assert.rejects(requestSec1cOverBinding(binding, request),
      Sec1cTransportRejected);
  }
  await assert.rejects(requestSec1cOverBinding({
    fetch: async () => { throw Error('unavailable'); },
  }, request), Sec1cTransportRejected);
  await assert.rejects(requestSec1cOverBinding({
    fetch: () => new Promise(() => {}),
  }, request), Sec1cTransportRejected, 'unresponsive private binding must time out');
  await assert.rejects(requestSec1cOverBinding({
    fetch: async () => response(proof),
  }, { ...request, challenge: 'x'.repeat(1025) }), Sec1cTransportRejected);
});

void test('SEC-1C opt-in manifest inherits exact private API config without changing normal release', () => {
  const root = new URL('../../', import.meta.url);
  const normal = JSON.parse(readFileSync(new URL('cloudflare/api/wrangler.isolated.jsonc', root)));
  const optIn = JSON.parse(readFileSync(new URL('cloudflare/api/wrangler.sec1c.jsonc', root)));
  assert.equal(normal.main, './worker.mjs');
  assert.equal(optIn.main, './worker.sec1c.mjs');
  assert.deepEqual({ ...optIn, main: normal.main }, normal);
  assert.equal(optIn.workers_dev, false);
  assert.equal(optIn.preview_urls, false);
  assert.equal(optIn.keep_vars, true);
  const local = JSON.parse(readFileSync(new URL('cloudflare/sec1c-local-operator.jsonc', root)));
  assert.equal(local.name, 'thelogbook-sec1c-local-only');
  assert.equal(local.workers_dev, false);
  assert.equal(local.preview_urls, false);
  assert.ok(!('routes' in local) && !('route' in local));
  assert.ok(!('d1_databases' in local) && !('vars' in local));
  assert.deepEqual(local.services, [{
    binding: 'SEC1C_API', service: normal.name, entrypoint: 'Sec1cOperator', remote: true,
  }]);
});

void test('SEC-1C local-only caller rejects browsers and invalid bindings', async () => {
  const { default: worker } = await import('../../cloudflare/sec1c-local-operator.mjs');
  const signed = await createLocalSec1cChallenge();
  const request = signed.request;
  const env = {
    CLOUD_ACCOUNT_KEK_V1: secret, CF05_SEC1C_ENABLED: 'one-off',
    CF05_SEC1C_OPERATOR_SESSION: request.session,
    CF05_SEC1C_OPERATOR_PUBLIC_KEY: signed.operatorPublicKey,
    CF05_SEC1C_SESSION_EXPIRES_AT_MS: String(Date.now() + 300_000),
  };
  const { default: handler } = await import('../../cloudflare/api/sec1c-operator-handler.mjs');
  const binding = { fetch: input => handler.fetch(input, env) };
  const endpoint = 'http://127.0.0.1:8788/__internal/sec1c/local-proof';
  const createRequest = (url = endpoint, headers = { 'content-type': 'application/json' }) =>
    new Request(url, { method: 'POST', headers, body: JSON.stringify(request) });
  const result = await worker.fetch(createRequest(), { SEC1C_API: binding });
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.equal(verifySec1cWithNode(request, await result.json(), secret), true);
  for (const [req, remote] of [
    [createRequest(endpoint, { 'content-type': 'application/json', origin: 'https://thelogbook.me' }), binding],
    [createRequest('http://elsewhere.test/__internal/sec1c/local-proof'), binding],
    [createRequest(endpoint + '?debug=1'), binding],
    [createRequest(), null],
  ]) {
    const reply = await worker.fetch(req, { SEC1C_API: remote });
    assert.equal(reply.status, 404);
    assert.equal(reply.headers.get('cache-control'), 'no-store');
  }
});

void test('SEC-1C local evidence rejects arbitrary provider fields before filesystem handoff', async () => {
  const signed = await createLocalSec1cChallenge();
  const env = {
    CLOUD_ACCOUNT_KEK_V1: secret, CF05_SEC1C_ENABLED: 'one-off',
    CF05_SEC1C_OPERATOR_SESSION: signed.request.session,
    CF05_SEC1C_OPERATOR_PUBLIC_KEY: signed.operatorPublicKey,
    CF05_SEC1C_SESSION_EXPIRES_AT_MS: String(Date.now() + 300_000),
  };
  const proof = await makeSec1cProof(signed.request, env);
  const source = {
    deployment: '12121212-1212-1212-1212-121212121212',
    version: '34343434-3434-3434-3434-343434343434',
  };
  const sha = 'a'.repeat(40);
  const safe = safeEvidence(signed.request, proof, source, sha);
  assert.deepEqual(Object.keys(safe), ['challenge', 'proof', 'source']);
  assert.deepEqual(Object.keys(safe.proof).sort(), [
    'challenge','ciphertext','expiresAtMs','format','iv','session','tag',
  ]);
  assert.equal(verifySec1cWithNode(safe.challenge, safe.proof, secret), true);
  assert.equal(safe.source.deployment, source.deployment);
  assert.deepEqual(Object.keys(safe.source).sort(), [
    'at','deployment','mainSha','version','worker',
  ]);
  for (const [challenge, alteredProof, alteredSource, alteredSha] of [
    [signed.request, { ...proof, extra: 'arbitrary upstream text' }, source, sha],
    [signed.request, { ...proof, ciphertext: 'invalid' }, source, sha],
    [signed.request, { ...proof, iv: 'AAA' }, source, sha],
    [signed.request, { ...proof, session: 'bogus' }, source, sha],
    [signed.request, proof, { ...source, version: '../../../other' }, sha],
    [signed.request, proof, source, 'not-a-commit'],
    [{ ...signed.request, debug: true }, proof, source, sha],
  ]) assert.throws(() => safeEvidence(challenge, alteredProof, alteredSource, alteredSha),
    /Untrusted/);
});

void test('SEC-1C refuses a Wrangler install that differs from its lockfile', async t => {
  const base = await mkdtemp(join(tmpdir(), 'sec1c-wrangler-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const put = async (path, value) => {
    await mkdir(dirname(join(base, path)), { recursive: true });
    await writeFile(join(base, path), typeof value === 'string' ? value : JSON.stringify(value));
  };
  await put('package-lock.json', { packages: {
    '': { name: 'fixture' },
    'node_modules/wrangler': { version: '2.0.0' },
    'node_modules/ws': { version: '1.0.1' },
    'node_modules/other-platform': { version: '1.0.0', optional: true },
  } });
  await put('node_modules/wrangler/package.json', { version: '2.0.0' });
  await put('node_modules/ws/package.json', { version: '1.0.1' });
  const stopped = () => assert.throws(() => verifyLockedWrangler(base), /wrangler:install/);

  stopped(); // The package is there but its entrypoint is not.
  await put('node_modules/wrangler/bin/wrangler.js', '');
  assert.doesNotThrow(() => verifyLockedWrangler(base));
  await put('node_modules/ws/package.json', { version: '1.0.0' });
  stopped();
  await rm(join(base, 'node_modules/ws'), { recursive: true });
  stopped();
});
