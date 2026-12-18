import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withFixture, owner, makeEnv, attempt, call, claim, retire } from './cf02-documents-fixture.mjs';
import { activateFixture, claims, input, receiptQuery, replaceSession, snapshot } from './cf02-online-session-fixture.mjs';
import { onlineBatchHash } from '../../cloudflare/api/online-session-contract.mjs';
import { commitOnlineSessionBatch, inspectOnlineSessionBatch } from '../../cloudflare/api/online-session-store.mjs';

void test('a replaced session cannot send a pending batch, but exact historical receipt remains inspectable',()=>withFixture(async db=>{
  await activateFixture(db);
  const env=makeEnv(db), committed=input();
  await commitOnlineSessionBatch(env,claims,committed);
  const pending=input('online-pending-01',2);
  const next=replaceSession(db);
  const before=snapshot(db);
  await assert.rejects(commitOnlineSessionBatch(env,claims,pending));
  await assert.rejects(commitOnlineSessionBatch(env,next.claims,pending),/session-replaced/);
  assert.deepEqual(await inspectOnlineSessionBatch(env,next.claims,await receiptQuery(committed)),
    {outcome:'committed',batchId:committed.batchId,requestHash:await onlineBatchHash(committed),committedRevision:2,currentRevision:2,sameSession:false,recoveryGeneration:2});
  assert.equal((await inspectOnlineSessionBatch(env,next.claims,await receiptQuery(pending))).outcome,'recovery-only');
  await assert.rejects(inspectOnlineSessionBatch(env,next.claims,{...await receiptQuery(pending),documents:pending.documents}));
  await assert.rejects(inspectOnlineSessionBatch(env,next.claims,{...await receiptQuery(committed),requestHash:'a'.repeat(64)}),/batch-id-conflict/);
  assert.deepEqual(snapshot(db),before);
  await commitOnlineSessionBatch(env,next.claims,input('online-current-01',2,next.newWitness));
  assert.equal(snapshot(db).revision,3);
  assert.equal((await inspectOnlineSessionBatch(env,next.claims,await receiptQuery(committed))).currentRevision,3);
}));

void test('old protocol cannot read, acknowledge or modify a fresh P4 owner even with a valid current session',()=>withFixture(async db=>{
  await activateFixture(db);
  const old=attempt('old-reader-receipt01',1,0);
  const oldClaim=claim('old-reader-mutation01',1,'another-synthetic-device',{s00:1});
  const oldRoutes=[['read',{paths:['']}],['scan',{after:null,expectedRevision:null}],['control',{}],
    ['receipt',{batchId:old.batchId}],['commit/status',{batchId:old.batchId,expectedRevision:0,expectedFenceEpoch:5,consentRevision:1,requestHash:'a'.repeat(64)}],
    ['commit',old],['replica/status',oldClaim],['replica/claim',oldClaim],['replica/cancel',oldClaim],
    ['replica/retire',retire('old-reader-retire01',1)]];
  const before=snapshot(db);
  for(const [route,body] of oldRoutes) assert.equal((await call(db,route,body)).status,403,route);
  assert.deepEqual(snapshot(db),before);
  assert.equal((await call(db,'online/page',{after:null,expectedRevision:null,expectedRecoveryGeneration:2})).status,200);
}));

void test('old protocol and direct revision advance cannot mutate an upgraded owner',()=>withFixture(async db=>{
  await activateFixture(db);
  const before=snapshot(db);
  assert.notEqual((await call(db,'commit',attempt('old-protocol-0001',1,1))).status,200);
  assert.notEqual((await call(db,'replica/claim',claim('old-protocol-0002',1))).status,200);
  assert.throws(()=>db.sqlite.prepare('UPDATE sync_state SET revision=2 WHERE uid=?').run(owner),/online-write-fenced/);
  assert.throws(()=>db.sqlite.prepare('UPDATE sync_state SET revision=2,write_protocol=3 WHERE uid=?').run(owner),/online-protocol-required|online-write-fenced/);
  assert.deepEqual(snapshot(db),before);
}));
