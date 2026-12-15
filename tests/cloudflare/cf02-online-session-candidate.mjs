import assert from 'node:assert/strict';
import { test } from 'node:test';
import { D1 } from './cloud-key-http-fixture.mjs';
import { runOneHealthErasureStep } from '../../cloudflare/jobs/health-erasure-worker.mjs';
import { TERMINAL_HEALTH_ERASURE_PROVEN_SQL } from '../../cloudflare/sql/terminal-health-erasure-proof.mjs';
import { withFixture, owner, syntheticSessionHash, makeEnv, attempt, call, claim, retire } from './cf02-documents-fixture.mjs';
import { onlineBatchHash } from '../../cloudflare/api/online-session-contract.mjs';
import { commitOnlineSessionBatch, inspectOnlineSessionBatch, readOnlineSessionPage, writeOnlineBulk } from '../../cloudflare/api/online-session-store.mjs';
import { finishOnlineConversion, stageOnlineConversionDocument, readOnlineProtocolState } from '../../cloudflare/api/online-conversion-store.mjs';

const witness = 'c'.repeat(64);
const claims = { uid: owner, authenticated: true, emailVerified: true, csrfVerified: true,
  rateGatePassed: true, sessionHash: syntheticSessionHash, fenceEpoch: 5, healthConsentRevision: 1 };

function input(id='online-batch-0001', revision=1, sessionWitness=witness, paths=['']) {
  return { batchId:id, expectedRevision:revision, expectedFenceEpoch:5, consentRevision:1, sessionWitness, expectedRecoveryGeneration:2,
    documents:paths.map(path=>({path,document:{_schemaVersion:1,
      _sync:{protocolVersion:4,revision:revision+1,consentRevision:1},
      _sealed:{format:'thelogbook-cloud-document',version:2,nonce:'A'.repeat(32),ciphertext:'B'.repeat(48)}
    }})) };
}

async function receiptQuery(batch) {
  const { documents: _documents, ...scope }=batch;
  return { ...scope,requestHash:await onlineBatchHash(batch) };
}

function conversionScope(revision=0, id='conversion-empty-0001', sessionWitness=witness) {
  return { conversionId:id, expectedRevision:revision, sessionWitness, expectedFenceEpoch:5, consentRevision:1, expectedRecoveryGeneration:2 };
}

async function activateFixture(db) {
  const result=await finishOnlineConversion(makeEnv(db),claims,{...conversionScope(),documentCount:0});
  assert.equal(result.committedRevision,1);
}

function snapshot(db) {
  return {
    revision:db.sqlite.prepare('SELECT revision FROM sync_state WHERE uid=?').get(owner).revision,
    docs:db.sqlite.prepare('SELECT * FROM sync_documents ORDER BY path').all(),
    receipts:db.sqlite.prepare('SELECT * FROM online_sync_receipts ORDER BY batch_id').all(),
    replicas:db.sqlite.prepare('SELECT * FROM sync_replicas ORDER BY slot').all(),
  };
}

function replaceSession(db) {
  const sessionHash='d'.repeat(64), newWitness='e'.repeat(64), now=Date.now()-1;
  db.sqlite.prepare(`INSERT INTO auth_sessions
    (token_hash,uid,auth_epoch,csrf_hash,issued_at_ms,idle_expires_at_ms,absolute_expires_at_ms)
    VALUES (?,?,?,?,?,?,?)`).run(sessionHash,owner,5,newWitness,now,now+86400000,now+2592000000);
  return { sessionHash,newWitness,claims:{...claims,sessionHash} };
}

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

void test('old protocol cannot read, acknowledge or modify an upgraded owner even with a valid current session',()=>withFixture(async db=>{
  const legacy=attempt('old-reader-receipt01',1,0);
  assert.equal((await call(db,'commit',legacy)).status,200);
  const oldClaim=claim('old-reader-mutation01',1,'another-synthetic-device',{s00:1});
  assert.equal((await call(db,'replica/claim',oldClaim)).status,200);
  const hash=db.sqlite.prepare('SELECT request_hash FROM sync_receipts WHERE uid=? AND batch_id=?').get(owner,legacy.batchId).request_hash;
  const status={batchId:legacy.batchId,expectedRevision:0,expectedFenceEpoch:5,consentRevision:1,requestHash:hash};
  const source=db.sqlite.prepare('SELECT path,revision,envelope_json FROM sync_documents WHERE uid=?').get(owner);
  const scope=conversionScope(2,'convert-old-reader01');
  await stageOnlineConversionDocument(makeEnv(db),claims,{...scope,path:source.path,sourceRevision:source.revision,
    sourceDocument:JSON.parse(source.envelope_json),document:input('unused-00000000001',2).documents[0].document});
  const oldRoutes=[['read',{paths:['']}],['scan',{after:null,expectedRevision:null}],['control',{}],
    ['receipt',{batchId:legacy.batchId}],['commit/status',status],['commit',legacy],
    ['replica/status',oldClaim],['replica/claim',oldClaim],['replica/cancel',oldClaim]];
  for(const [route,body] of oldRoutes) assert.equal((await call(db,route,body)).status,200,route);
  await finishOnlineConversion(makeEnv(db),claims,{...scope,documentCount:1});
  const before=snapshot(db);
  for(const [route,body] of [...oldRoutes,['replica/retire',retire('old-reader-retire01',3)]]) {
    assert.equal((await call(db,route,body)).status,403,route);
  }
  assert.deepEqual(snapshot(db),before);
  // Old receipts are retained for deliberate evidence recovery, not an
  // invitation for the old browser to adopt a replica or clear a journal.
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM sync_receipts WHERE uid=?').get(owner).n,1);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM sync_replica_mutations WHERE uid=?').get(owner).n,1);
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

void test('online candidate rejects wrong protocol, plaintext, owner, consent, CSRF and SQL-time session replacement',()=>withFixture(async db=>{
  await activateFixture(db);
  const env=makeEnv(db), batch=input(), before=snapshot(db);
  const wrongProtocol=structuredClone(batch);wrongProtocol.documents[0].document._sync.protocolVersion=3;
  await assert.rejects(commitOnlineSessionBatch(env,claims,wrongProtocol));
  const malformed=structuredClone(batch);malformed.documents[0].document.business={secret:'synthetic'};
  await assert.rejects(commitOnlineSessionBatch(env,claims,malformed));
  await assert.rejects(commitOnlineSessionBatch(env,{...claims,uid:'other-owner'},batch));
  await assert.rejects(commitOnlineSessionBatch(env,{...claims,healthConsentRevision:3},batch));
  await assert.rejects(commitOnlineSessionBatch(env,{...claims,csrfVerified:false},batch));
  assert.deepEqual(snapshot(db),before);
  const realBatch=db.batch.bind(db);
  db.batch=async statements=>{replaceSession(db);return realBatch(statements);};
  await assert.rejects(commitOnlineSessionBatch(env,claims,batch));
  assert.deepEqual(snapshot(db),before);
}));

void test('independent denial or noncurrent health generation never becomes an online write grant',()=>withFixture(async (db,_second,recovery)=>{
  await activateFixture(db);
  const env=makeEnv(db), before=snapshot(db);
  recovery.sqlite.prepare("UPDATE recovery_control SET mode='sealed',generation=3 WHERE singleton=1").run();
  await assert.rejects(commitOnlineSessionBatch(env,claims,input()));
  assert.deepEqual(snapshot(db),before);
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

void test('online HTTP routes use bounded DTOs, CSRF, current session and exact receipt',()=>withFixture(async db=>{
  const batch=input();
  const page={after:null,expectedRevision:null,expectedRecoveryGeneration:2};
  // The additive schema does not activate a Protocol 3 owner. A request
  // cannot silently switch it or fall back to the old writer.
  assert.equal((await call(db,'online/page',page)).status,503);
  await activateFixture(db);
  const initial=snapshot(db);
  for(const [route,body] of [['online/page',page],['online/receipt',await receiptQuery(batch)],['online/commit',batch]]) {
    assert.equal((await call(db,route,body,{env:makeEnv(db,{csrfVerified:false})})).status,403);
    assert.equal((await call(db,route,{...body,extra:true})).status,400);
    assert.equal((await call(db,route,body,{headers:{Origin:'https://other.invalid'}})).status,403);
  }
  assert.deepEqual(snapshot(db),initial);
  const written=await call(db,'online/commit',batch);
  assert.equal(written.status,200);
  assert.equal(written.body.requestHash,await onlineBatchHash(batch));
  assert.deepEqual((await call(db,'online/receipt',await receiptQuery(batch))).body,written.body);
  const read=await call(db,'online/page',page);
  assert.equal(read.status,200);
  assert.equal(read.body.revision,2);
  assert.deepEqual(read.body.documents[0].document,batch.documents[0].document);
  const replacement=replaceSession(db);
  assert.equal((await call(db,'online/commit',input('online-http-old01',2))).status,403);
  assert.equal((await call(db,'online/commit',input('online-http-old02',2),{env:makeEnv(db,replacement.claims)})).status,403);
  assert.equal((await call(db,'online/receipt',await receiptQuery(batch),{env:makeEnv(db,replacement.claims)})).body.sameSession,false);
  assert.equal(snapshot(db).receipts.length,1);
}));


void test('legacy erasure cannot finalize an upgraded owner while online receipts survive',()=>withFixture(async db=>{
  await activateFixture(db);
  await commitOnlineSessionBatch(makeEnv(db),claims,input());
  db.sqlite.prepare('INSERT INTO health_erasure_jobs (uid,consent_revision,fence_epoch,requested_at_ms) VALUES (?,?,?,?)')
    .run(owner,1,5,Date.now());
  const lease='a'.repeat(64);
  db.sqlite.prepare("UPDATE health_erasure_jobs SET status='processing',lease_epoch=1,lease_token=?,lease_until_ms=? WHERE uid=?")
    .run(lease,Date.now()+30000,owner);
  db.sqlite.prepare('DELETE FROM sync_documents WHERE uid=?').run(owner);
  db.sqlite.prepare('DELETE FROM sync_replica_mutations WHERE uid=?').run(owner);
  db.sqlite.prepare('DELETE FROM sync_receipts WHERE uid=?').run(owner);
  db.sqlite.prepare('DELETE FROM sync_replicas WHERE uid=?').run(owner);
  assert.throws(()=>db.sqlite.prepare("UPDATE health_erasure_jobs SET phase='awaiting-keys' WHERE uid=?").run(owner),/online-receipts-not-erased/);
  assert.equal(db.sqlite.prepare('SELECT phase FROM health_erasure_jobs WHERE uid=?').get(owner).phase,'data');
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM online_sync_receipts WHERE uid=?').get(owner).n,1);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM health_erasure_finalizations WHERE uid=?').get(owner).n,0);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM cloud_account_keys WHERE uid=?').get(owner).n,1);
}));


void test('conversion stages all source documents and switches atomically, retaining exact legacy bytes',()=>withFixture(async db=>{
  const paths=['',...Array.from({length:7},(_,i)=>'history_months/2026-0'+(i+1))];
  assert.equal((await call(db,'commit',attempt('legacy-conversion01',1,0,paths))).status,200);
  assert.equal((await call(db,'commit',attempt('legacy-conversion02',2,1,['nutrition_months/2026-12']))).status,200);
  const source=db.sqlite.prepare('SELECT path,revision,envelope_json FROM sync_documents WHERE uid=? ORDER BY path').all(owner);
  assert.equal(source.length,9);
  const env=makeEnv(db), scope=conversionScope(2,'convert-full-archive1');
  const stage=(row)=>({...scope,path:row.path,sourceRevision:row.revision,sourceDocument:JSON.parse(row.envelope_json),
    document:input('unused-00000000001',2,witness,[row.path]).documents[0].document});
  assert.equal((await readOnlineProtocolState(env,claims,{expectedRecoveryGeneration:2})).writeProtocol,3);
  assert.throws(()=>db.sqlite.prepare('UPDATE sync_state SET write_protocol=4,revision=3 WHERE uid=?').run(owner),/online-conversion-fenced/);
  for(const row of source.slice(0,8)) await stageOnlineConversionDocument(env,claims,stage(row));
  await assert.rejects(finishOnlineConversion(env,claims,{...scope,documentCount:9}),/commit-unconfirmed/);
  assert.deepEqual(db.sqlite.prepare('SELECT path,revision,envelope_json FROM sync_documents WHERE uid=? ORDER BY path').all(owner),source);
  await stageOnlineConversionDocument(env,claims,stage(source[0])); // exact retry
  const changed=stage(source[0]); changed.document._sealed.ciphertext='C'.repeat(48);
  await assert.rejects(stageOnlineConversionDocument(env,claims,changed),/batch-id-conflict/);
  await stageOnlineConversionDocument(env,claims,stage(source[8]));
  // Force rollback after some staged documents would have been replaced.
  db.sqlite.exec("CREATE TRIGGER fail_conversion BEFORE UPDATE ON sync_documents WHEN NEW.path='nutrition_months/2026-12' BEGIN SELECT RAISE(ABORT,'synthetic'); END;");
  await assert.rejects(finishOnlineConversion(env,claims,{...scope,documentCount:9}),/commit-unconfirmed/);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM online_conversion_receipts').get().n,0);
  assert.deepEqual(db.sqlite.prepare('SELECT path,revision,envelope_json FROM sync_documents WHERE uid=? ORDER BY path').all(owner),source);
  db.sqlite.exec('DROP TRIGGER fail_conversion');
  const proof=await finishOnlineConversion(env,claims,{...scope,documentCount:9});
  assert.equal(proof.committedRevision,3);
  assert.deepEqual(await finishOnlineConversion(env,claims,{...scope,documentCount:9}),proof);
  assert.deepEqual(db.sqlite.prepare('SELECT path,source_revision AS revision,legacy_envelope_json AS envelope_json FROM online_conversion_documents WHERE uid=? ORDER BY path').all(owner),source);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM online_conversion_documents WHERE converted_envelope_json IS NOT NULL').get().n,0);
  const page=await readOnlineSessionPage(env,claims,{after:null,expectedRevision:null,expectedRecoveryGeneration:2});
  assert.equal(page.revision,3); assert.equal(page.complete,false);
  assert.equal(page.documents.length,8);
  assert.ok(page.documents.every(d=>d.document._sync.protocolVersion===4&&d.revision===3));
  assert.notEqual((await call(db,'commit',attempt('legacy-after-convert1',3,3))).status,200);
  await assert.rejects(stageOnlineConversionDocument(env,claims,stage(source[0])),/revision-changed/);
}));

void test('conversion rejects a changed source, another session, and a new Recovery generation',()=>withFixture(async(db,_second,recovery)=>{
  assert.equal((await call(db,'commit',attempt('legacy-conversion03',1))).status,200);
  const source=db.sqlite.prepare('SELECT path,revision,envelope_json FROM sync_documents WHERE uid=?').get(owner);
  const scope=conversionScope(1,'convert-source-change');
  const entry={...scope,path:'',sourceRevision:1,sourceDocument:JSON.parse(source.envelope_json),
    document:input('unused-00000000001',1).documents[0].document};
  const wrong=structuredClone(entry);wrong.sourceDocument._sealed.ciphertext='C'.repeat(48);
  await assert.rejects(stageOnlineConversionDocument(makeEnv(db),claims,wrong),/commit-unconfirmed/);
  await stageOnlineConversionDocument(makeEnv(db),claims,entry);
  assert.equal((await call(db,'commit',attempt('legacy-conversion04',2,1))).status,200);
  await assert.rejects(finishOnlineConversion(makeEnv(db),claims,{...scope,documentCount:1}),/revision-changed/);
  const next=replaceSession(db);
  await assert.rejects(finishOnlineConversion(makeEnv(db),next.claims,{...scope,expectedRevision:2,documentCount:1}),/session-replaced/);
  const newEntry={...entry,...conversionScope(2,'convert-source-restart',next.newWitness),sourceRevision:2,
    sourceDocument:JSON.parse(db.sqlite.prepare('SELECT envelope_json FROM sync_documents WHERE uid=?').get(owner).envelope_json),
    document:input('unused-00000000002',2,next.newWitness).documents[0].document};
  await stageOnlineConversionDocument(makeEnv(db),next.claims,newEntry);
  recovery.sqlite.prepare("UPDATE recovery_control SET mode='sealed',generation=3 WHERE singleton=1").run();
  await assert.rejects(finishOnlineConversion(makeEnv(db),next.claims,{...conversionScope(2,'convert-source-restart',next.newWitness),documentCount:1}));
  assert.equal(db.sqlite.prepare('SELECT write_protocol FROM sync_state WHERE uid=?').get(owner).write_protocol,3);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM online_conversion_receipts').get().n,0);
}));


void test('conversion HTTP routes enforce the current session, strict scope, and Recovery generation',()=>withFixture(async db=>{
  const scope=conversionScope();
  const status=await call(db,'online/status',{expectedRecoveryGeneration:2});
  assert.equal(status.status,200);assert.equal(status.body.writeProtocol,3);
  assert.equal((await call(db,'online/status',{expectedRecoveryGeneration:4})).status,409);
  assert.equal((await call(db,'online/status',{expectedRecoveryGeneration:2,extra:true})).status,400);
  const finish={...scope,documentCount:0};
  assert.equal((await call(db,'online/convert/finish',finish,{env:makeEnv(db,{csrfVerified:false})})).status,403);
  const result=await call(db,'online/convert/finish',finish);
  assert.equal(result.status,200);assert.equal(result.body.committedRevision,1);
  assert.deepEqual((await call(db,'online/convert/finish',finish)).body,result.body);
  assert.equal((await call(db,'online/status',{expectedRecoveryGeneration:2})).body.writeProtocol,4);
  const next=replaceSession(db);
  assert.equal((await call(db,'online/convert/finish',finish,{env:makeEnv(db,next.claims)})).status,403);
}));

void test('bounded erasure drains all converted documents and receipts before terminal proof',()=>withFixture(async db=>{
  const paths=['',...Array.from({length:6},(_,i)=>'history_months/2026-0'+(i+1))];
  assert.equal((await call(db,'commit',attempt('legacy-erase-online01',1,0,paths))).status,200);
  const env=makeEnv(db), scope=conversionScope(1,'convert-erase-online01');
  const source=db.sqlite.prepare('SELECT path,revision,envelope_json FROM sync_documents WHERE uid=? ORDER BY path').all(owner);
  for(const row of source) await stageOnlineConversionDocument(env,claims,{...scope,path:row.path,sourceRevision:row.revision,
    sourceDocument:JSON.parse(row.envelope_json),document:input('unused-00000000001',1,witness,[row.path]).documents[0].document});
  await finishOnlineConversion(env,claims,{...scope,documentCount:source.length});
  await commitOnlineSessionBatch(env,claims,input('online-erase-batch01',2));
  const count=table=>db.sqlite.prepare('SELECT count(*) AS n FROM '+table+' WHERE uid=?').get(owner).n;
  assert.equal(count('online_conversion_documents'),7);
  assert.equal(count('online_conversion_receipts'),1);
  assert.equal(count('online_sync_receipts'),1);
  const stagedBulk=await bulkFixture(3,'bulk-erasure-test01');
  await writeOnlineBulk(env,claims,stagedBulk.stage(true,stagedBulk.documents.slice(0,8)));
  assert.equal(count('online_bulk_documents'),8);
  db.sqlite.prepare('INSERT INTO health_erasure_jobs (uid,consent_revision,fence_epoch,requested_at_ms) VALUES (?,?,?,?)')
    .run(owner,1,5,Date.now()-1000);
  const primary=new D1(db.sqlite), steps=[];
  for(let i=0;i<24;i++) {
    const result=await runOneHealthErasureStep(primary);
    steps.push(result);
    if(result.outcome==='complete') break;
    assert.ok(['progress','awaiting-keys'].includes(result.outcome));
    assert.equal(count('cloud_account_keys'),1);
    assert.equal(count('health_erasure_finalizations'),0);
    db.sqlite.prepare('UPDATE health_erasure_jobs SET lease_until_ms=? WHERE uid=?').run(Date.now()-60000,owner);
  }
  assert.deepEqual(steps.filter(s=>s.table?.startsWith('online_')).map(s=>[s.table,s.removed]),[
    ['online_sync_receipts',1],['online_conversion_documents',4],['online_conversion_documents',3],['online_conversion_receipts',1],
    ['online_bulk_documents',4],['online_bulk_documents',4],
  ]);
  assert.equal(steps.at(-1).outcome,'complete');
  for(const table of ['online_sync_receipts','online_conversion_documents','online_conversion_receipts','online_bulk_documents','cloud_account_keys']) assert.equal(count(table),0);
  assert.equal(db.sqlite.prepare('SELECT '+TERMINAL_HEALTH_ERASURE_PROVEN_SQL+' AS proven FROM sync_subjects s WHERE uid=?').get(owner).proven,1);
  assert.equal(db.sqlite.prepare('SELECT write_protocol FROM sync_state WHERE uid=?').get(owner).write_protocol,4);
}));

async function bulkFixture(revision=1,id='bulk-archive-00001',sessionWitness=witness) {
  const paths=['',...Array.from({length:9},(_,i)=>'nutrition_months/2026-0'+(i+1))];
  const {documents,...scope}=input(id,revision,sessionWitness,paths);
  const manifest=await Promise.all(documents.map(async ({path,document})=>({path,hash:await onlineBatchHash(document)})));
  const finish={...scope,phase:'finish',manifest};
  const query={...scope,requestHash:await onlineBatchHash(finish)};
  const stage=(start,docs)=>({...query,phase:'stage',documentCount:manifest.length,start,documents:docs});
  return {documents,finish,query,stage};
}

void test('large bulk upload is invisible until exact manifest commits all months atomically',()=>withFixture(async db=>{
  await activateFixture(db);
  const bulk=await bulkFixture(), before=snapshot(db);
  assert.equal((await call(db,'online/bulk',bulk.stage(true,bulk.documents.slice(0,8)))).body.outcome,'staged');
  assert.deepEqual(snapshot(db),before);
  assert.equal((await call(db,'online/bulk',bulk.finish)).status,503);
  assert.deepEqual(snapshot(db),before);
  assert.equal((await call(db,'online/bulk',bulk.stage(false,bulk.documents.slice(8)))).body.outcome,'staged');
  // A repeated initial page cannot clear the completed prefix.
  assert.equal((await call(db,'online/bulk',bulk.stage(true,bulk.documents.slice(0,8)))).body.outcome,'staged');
  const changed=structuredClone(bulk.finish);
  changed.manifest[9].hash='a'.repeat(64);
  assert.notEqual((await call(db,'online/bulk',changed)).status,200);
  assert.deepEqual(snapshot(db),before);
  const result=await call(db,'online/bulk',bulk.finish);
  assert.equal(result.status,200);
  assert.equal(result.body.outcome,'committed');
  assert.equal(result.body.requestHash,bulk.query.requestHash);
  assert.equal(result.body.committedRevision,2);
  assert.equal(snapshot(db).docs.length,10);
  assert.equal(snapshot(db).receipts.length,1);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM online_bulk_documents').get().n,0);
  assert.deepEqual((await call(db,'online/receipt',bulk.query)).body,result.body);
  assert.deepEqual((await call(db,'online/bulk',bulk.finish)).body,result.body);
  assert.equal(snapshot(db).revision,2);
}));

void test('bulk apply rolls back documents and receipt on a late row failure; retry is exact',()=>withFixture(async db=>{
  await activateFixture(db);
  const bulk=await bulkFixture(),before=snapshot(db),env=makeEnv(db);
  await writeOnlineBulk(env,claims,bulk.stage(true,bulk.documents.slice(0,8)));
  await writeOnlineBulk(env,claims,bulk.stage(false,bulk.documents.slice(8)));
  db.sqlite.exec("CREATE TRIGGER synthetic_bulk_failure BEFORE INSERT ON sync_documents WHEN NEW.path='nutrition_months/2026-09' BEGIN SELECT RAISE(ABORT,'synthetic'); END;");
  assert.notEqual((await call(db,'online/bulk',bulk.finish)).status,200);
  assert.deepEqual(snapshot(db),before);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM online_bulk_documents').get().n,10);
  db.sqlite.exec('DROP TRIGGER synthetic_bulk_failure');
  assert.equal((await call(db,'online/bulk',bulk.finish)).body.outcome,'committed');
  assert.equal(snapshot(db).docs.length,10);
}));

void test('bulk stage cannot publish under a new session, changed revision or Recovery generation',()=>withFixture(async db=>{
  await activateFixture(db);
  const bulk=await bulkFixture(), before=snapshot(db);
  assert.equal((await call(db,'online/bulk',bulk.stage(true,bulk.documents.slice(0,8)))).status,200);
  const next=replaceSession(db),nextEnv=makeEnv(db,next.claims);
  assert.equal((await call(db,'online/bulk',bulk.stage(false,bulk.documents.slice(8)),{env:nextEnv})).status,403);
  assert.equal((await call(db,'online/bulk',bulk.finish,{env:nextEnv})).status,403);
  assert.deepEqual(snapshot(db),before);
  const replacement=await bulkFixture(1,'bulk-replacement-01',next.newWitness);
  assert.equal((await call(db,'online/bulk',replacement.stage(true,replacement.documents.slice(0,8)),{env:nextEnv})).status,200);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM online_bulk_documents WHERE batch_id=?').get(bulk.query.batchId).n,0);
  assert.equal((await call(db,'online/bulk',{...replacement.finish,expectedRecoveryGeneration:4},{env:nextEnv})).status,409);
  assert.equal((await call(db,'online/commit',input('bulk-intervening01',1,next.newWitness),{env:nextEnv})).status,200);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM online_bulk_documents').get().n,0);
  assert.notEqual((await call(db,'online/bulk',replacement.finish,{env:nextEnv})).status,200);
  assert.equal(snapshot(db).docs.length,1);
}));
