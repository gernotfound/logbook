import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { verifySec1cWithNode } from '../../scripts/cf05-sec1c-independent-verifier.mjs';
import {
  makeSec1cProof, verifySec1cProof, createLocalSec1cChallenge, prepareLocalSec1cOperator, Sec1cRejected,
} from '../../cloudflare/api/sec1c-kek-proof.mjs';

const nowMs = 1796460000000;
const secret = randomBytes(32).toString('base64');
async function fixture() {
  const signed = await createLocalSec1cChallenge({ nowMs });
  const env = { CLOUD_ACCOUNT_KEK_V1: secret, CF05_SEC1C_ENABLED: 'one-off',
    CF05_SEC1C_OPERATOR_SESSION: signed.request.session,
    CF05_SEC1C_OPERATOR_PUBLIC_KEY: signed.operatorPublicKey };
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
});

void test('SEC-1C operator handler stays disabled, private-only, bounded and fail-closed', async () => {
  const { default: handler } = await import('../../cloudflare/api/sec1c-operator-handler.mjs');
  const { request, env } = await (async () => {
    const signed = await createLocalSec1cChallenge();
    return { request: signed.request, env: {
      CLOUD_ACCOUNT_KEK_V1: secret, CF05_SEC1C_ENABLED: 'one-off',
      CF05_SEC1C_OPERATOR_SESSION: signed.request.session,
      CF05_SEC1C_OPERATOR_PUBLIC_KEY: signed.operatorPublicKey,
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
  };
  const proof = await makeSec1cProof(request, env, { nowMs: nowMs + 600_001 });
  assert.equal(verifySec1cWithNode(request, proof, secret), true);
  await assert.rejects(makeSec1cProof(request, env,
    { nowMs: request.expiresAtMs }), Sec1cRejected);
  await assert.rejects(operator.signChallenge({ nowMs: Number.MAX_SAFE_INTEGER }),
    Sec1cRejected);
});
