import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CloudKeyUnavailableError, unwrapCloudAccountDataKey, wrapCloudAccountDataKey,
} from '../../cloudflare/api/cloud-key-crypto.mjs';
import {
  rehearseCloudAccountKekRotation, unwrapRotatedCloudAccountDataKey,
} from '../../cloudflare/api/cloud-key-rotation.mjs';

const CURRENT = Buffer.alloc(32, 42).toString('base64');
const NEXT = Buffer.alloc(32, 99).toString('base64');
const ADK = new Uint8Array(32).fill(89);

void test('synthetic KEK rotation rewraps a v1 envelope without changing production unwrap', async () => {
  const live = await wrapCloudAccountDataKey('owner-a', ADK, CURRENT);
  assert.equal(live.keyVersion, 1);
  const rotated = await rehearseCloudAccountKekRotation({
    uid: 'owner-a', envelope: live, currentKek: CURRENT, nextKek: NEXT,
  });
  assert.equal(rotated.keyVersion, 2);
  assert.notEqual(rotated.ciphertext, live.ciphertext);
  assert.deepEqual(await unwrapRotatedCloudAccountDataKey('owner-a', rotated, NEXT), ADK);
  assert.deepEqual(await unwrapCloudAccountDataKey('owner-a', live, CURRENT), ADK);
  await assert.rejects(unwrapCloudAccountDataKey('owner-a', rotated, NEXT), CloudKeyUnavailableError);
  await assert.rejects(unwrapRotatedCloudAccountDataKey('owner-a', rotated, CURRENT), CloudKeyUnavailableError);
  await assert.rejects(unwrapCloudAccountDataKey('owner-a', live, NEXT), CloudKeyUnavailableError);
});

void test('synthetic KEK rotation fails closed on the wrong current key or identical keys', async () => {
  const live = await wrapCloudAccountDataKey('owner-a', ADK, CURRENT);
  await assert.rejects(rehearseCloudAccountKekRotation({
    uid: 'owner-a', envelope: live, currentKek: NEXT, nextKek: CURRENT,
  }), CloudKeyUnavailableError);
  await assert.rejects(rehearseCloudAccountKekRotation({
    uid: 'owner-a', envelope: live, currentKek: CURRENT, nextKek: CURRENT,
  }), CloudKeyUnavailableError);
  assert.deepEqual(await unwrapCloudAccountDataKey('owner-a', live, CURRENT), ADK);
});
