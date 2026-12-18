import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withFixture, makeEnv } from './cf02-documents-fixture.mjs';
import { activateFixture, claims, input, receiptQuery, snapshot, witness } from './cf02-online-session-fixture.mjs';
import { commitOnlineSessionBatch, inspectOnlineSessionBatch, readOnlineSessionPage } from '../../cloudflare/api/online-session-store.mjs';

void test('lost response is reconciled by exact receipt; a failed document rolls back the full transaction',()=>withFixture(async db=>{
  await activateFixture(db);
  const env=makeEnv(db), realBatch=db.batch.bind(db);
  db.batch=async statements=>{await realBatch(statements);throw Error('synthetic lost response');};
  assert.equal((await commitOnlineSessionBatch(env,claims,input())).committedRevision,2);
  db.batch=realBatch;
  const before=snapshot(db);
  db.sqlite.exec("CREATE TRIGGER synthetic_fail_doc BEFORE INSERT ON sync_documents WHEN NEW.path='history_months/2026-12' BEGIN SELECT RAISE(ABORT,'synthetic failure'); END;");
  await assert.rejects(commitOnlineSessionBatch(env,claims,input('online-failure-01',2,witness,['','history_months/2026-12'])),/commit-unconfirmed/);
  assert.deepEqual(snapshot(db),before);
}));

void test('a Recovery generation change invalidates pending writes and pinned reads without erasing receipts',()=>withFixture(async (db,_second,recovery)=>{
  await activateFixture(db);
  const env=makeEnv(db), batch=input();
  await commitOnlineSessionBatch(env,claims,batch);
  const pending=input('online-recovery-01',2);
  const before=snapshot(db);
  recovery.sqlite.prepare("UPDATE recovery_control SET mode='sealed',generation=3 WHERE singleton=1").run();
  recovery.sqlite.prepare("UPDATE recovery_control SET mode='open',generation=4 WHERE singleton=1").run();
  await assert.rejects(commitOnlineSessionBatch(env,claims,pending),/recovery-generation-changed/);
  await assert.rejects(readOnlineSessionPage(env,claims,{after:null,expectedRevision:null,expectedRecoveryGeneration:2}));
  const observed=await inspectOnlineSessionBatch(env,claims,await receiptQuery(pending));
  assert.equal(observed.outcome,'recovery-only');
  assert.equal(observed.sameSession,true);
  assert.equal(observed.recoveryGeneration,4);
  const receipt=await inspectOnlineSessionBatch(env,claims,await receiptQuery(batch));
  assert.equal(receipt.outcome,'committed');
  assert.equal(receipt.recoveryGeneration,4);
  assert.equal((await readOnlineSessionPage(env,claims,{after:null,expectedRevision:null,expectedRecoveryGeneration:4})).recoveryGeneration,4);
  assert.deepEqual(snapshot(db),before);
}));
