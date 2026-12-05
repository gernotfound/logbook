import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  makeSec1cProof, verifySec1cProof, createLocalSec1cChallenge, Sec1cRejected,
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
  assert.equal(await verify(request, second), true);
  assert.notEqual(first.iv, second.iv);
  assert.notEqual(first.ciphertext, request.challenge);
  assert.deepEqual(Object.keys(first).sort(),
    ['challenge','ciphertext','expiresAtMs','format','iv','session','tag']);
  assert.equal(JSON.stringify(first).includes(secret), false);
  assert.equal(await verify(request, first, randomBytes(32).toString('base64')), false);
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
  ]) assert.equal(await verify(request, forged), false);
  assert.equal(await verifySec1cProof(request, proof, secret,
    { nowMs: request.expiresAtMs }), false);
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
