import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withFixture, owner, makeEnv } from './cf02-documents-fixture.mjs';
import { activateFixture, claims, input, receiptQuery, replaceSession, snapshot, witness } from './cf02-online-session-fixture.mjs';
import { onlineBatchHash } from '../../cloudflare/api/online-session-contract.mjs';
import { commitOnlineSessionBatch, inspectOnlineSessionBatch, readOnlineSessionPage } from '../../cloudflare/api/online-session-store.mjs';

void test('online candidate commits through one session and revision despite five old memberships',()=>withFixture(async db=>{
  await activateFixture(db);
  const now=Date.now();
  for(let i=1;i<5;i++) db.sqlite.prepare(`INSERT INTO sync_replicas
    (uid,slot,replica_id,generation,lease_until_ms,checkpoint_at_ms,checkpoint_clock_json,last_seq,status)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(owner,'s0'+i,'old-device-'+i,1,now+86400000,now,'{}',0,'active');
  const env=makeEnv(db), before=snapshot(db), batch=input();
  assert.equal((await inspectOnlineSessionBatch(env,claims,await receiptQuery(batch))).outcome,'retryable');
  assert.deepEqual(await commitOnlineSessionBatch(env,claims,batch),
    {outcome:'committed',batchId:batch.batchId,requestHash:await onlineBatchHash(batch),committedRevision:2,currentRevision:2,sameSession:true,recoveryGeneration:2});
  const after=snapshot(db);
  assert.equal(after.revision,2);
  assert.equal(after.receipts.length,1);
  assert.equal(after.docs.length,1);
  assert.deepEqual(after.replicas,before.replicas);
  assert.equal((await commitOnlineSessionBatch(env,claims,batch)).committedRevision,2);
  assert.deepEqual(snapshot(db),after);
  const changed=structuredClone(batch);
  changed.documents[0].document._sealed.ciphertext='C'.repeat(48);
  await assert.rejects(commitOnlineSessionBatch(env,claims,changed),/batch-id-conflict/);
  await assert.rejects(commitOnlineSessionBatch(env,claims,input('online-stale-0001')),/revision-changed/);
  assert.deepEqual(snapshot(db),after);
}));

void test('online reader uses bounded pages pinned to the same authoritative revision',()=>withFixture(async db=>{
  await activateFixture(db);
  const env=makeEnv(db);
  const paths=['',...Array.from({length:7},(_,i)=>'history_months/2026-0'+(i+1))];
  await commitOnlineSessionBatch(env,claims,input('online-page-0001',1,witness,paths));
  await commitOnlineSessionBatch(env,claims,input('online-page-0002',2,witness,['nutrition_months/2026-12']));
  const first=await readOnlineSessionPage(env,claims,{after:null,expectedRevision:null,expectedRecoveryGeneration:2});
  assert.equal(first.revision,3);
  assert.equal(first.documents.length,8);
  assert.equal(first.complete,false);
  assert.ok(first.documents.every(d=>d.revision===2));
  const tail=await readOnlineSessionPage(env,claims,{after:first.nextAfter,expectedRevision:first.revision,expectedRecoveryGeneration:2});
  assert.equal(tail.complete,true);
  assert.equal(tail.documents[0].path,'nutrition_months/2026-12');
  assert.equal(tail.documents[0].revision,3);
  await commitOnlineSessionBatch(env,claims,input('online-page-0003',3));
  await assert.rejects(readOnlineSessionPage(env,claims,{after:first.nextAfter,expectedRevision:first.revision,expectedRecoveryGeneration:2}),/revision-changed/);
  const next=replaceSession(db);
  await assert.rejects(readOnlineSessionPage(env,claims,{after:null,expectedRevision:null,expectedRecoveryGeneration:2}));
  assert.equal((await readOnlineSessionPage(env,next.claims,{after:null,expectedRevision:null,expectedRecoveryGeneration:2})).revision,4);
}));
