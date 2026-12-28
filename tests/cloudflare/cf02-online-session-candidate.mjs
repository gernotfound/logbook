import assert from 'node:assert/strict';
import { test } from 'node:test';
import { D1 } from './cloud-key-http-fixture.mjs';
import { runOneHealthErasureStep } from '../../cloudflare/jobs/health-erasure-worker.mjs';
import { TERMINAL_HEALTH_ERASURE_PROVEN_SQL } from '../../cloudflare/sql/terminal-health-erasure-proof.mjs';
import { withFixture, owner, makeEnv, attempt, call } from './cf02-documents-fixture.mjs';
import { onlineBatchHash } from '../../cloudflare/api/online-session-contract.mjs';
import { commitOnlineSessionBatch, writeOnlineBulk } from '../../cloudflare/api/online-session-store.mjs';
import { finishOnlineConversion, readOnlineProtocolState } from '../../cloudflare/api/online-conversion-store.mjs';
import { activateFixture, claims, conversionScope, input, receiptQuery, replaceSession, snapshot, witness } from './cf02-online-session-fixture.mjs';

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


void test('fresh activation rejects a nonempty P3 archive without altering any previous ciphertext',()=>withFixture(async db=>{
  const paths=['','history_months/2026-01'];
  assert.equal((await call(db,'commit',attempt('unexpected-p3-archive01',1,0,paths))).status,200);
  const env=makeEnv(db), before=snapshot(db);
  const proof=await readOnlineProtocolState(env,claims,{expectedRecoveryGeneration:2});
  assert.equal(proof.writeProtocol,3);
  assert.equal(proof.revision,1);
  await assert.rejects(finishOnlineConversion(env,claims,{...conversionScope(1),documentCount:2}));
  await assert.rejects(finishOnlineConversion(env,claims,{...conversionScope(),documentCount:0}),/revision-changed/);
  assert.throws(()=>db.sqlite.prepare('UPDATE sync_state SET write_protocol=4,revision=2 WHERE uid=?').run(owner),/online-conversion-fenced/);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM online_conversion_receipts').get().n,0);
  assert.deepEqual(snapshot(db),before);
}));

void test('fresh activation fences a concurrent old write and rejects head regression',()=>withFixture(async db=>{
  const env=makeEnv(db);
  const before=snapshot(db);
  const query={...conversionScope(),documentCount:0};
  await assert.rejects(finishOnlineConversion(env,claims,query,async()=>{
    assert.equal((await call(db,'commit',attempt('racing-p3-archive01',1,0))).status,200);
  }),/commit-unconfirmed/);
  const raced=snapshot(db);
  assert.equal(raced.revision,1);
  assert.equal(raced.docs.length,1);
  assert.equal(db.sqlite.prepare('SELECT write_protocol FROM sync_state WHERE uid=?').get(owner).write_protocol,3);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM online_conversion_receipts').get().n,0);
  assert.notDeepEqual(raced,before);
  // The actual monotonic head guard must reject a regression as well.
  assert.throws(()=>db.sqlite.prepare('UPDATE sync_state SET revision=0 WHERE uid=?').run(owner),/sync-revision-regression/);
  assert.deepEqual(snapshot(db),raced);
}));

void test('fresh activation rejects inconsistent restored data at a zero head',()=>withFixture(async db=>{
  const env=makeEnv(db), query={...conversionScope(),documentCount:0};
  assert.equal((await call(db,'commit',attempt('restored-p3-archive1',1,0))).status,200);
  // Model an inconsistent restored database in this disposable fixture only.
  const guards=db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type='trigger' AND tbl_name='sync_state' AND instr(sql,'sync-revision-regression')>0").all();
  assert.equal(guards.length,1);
  const guard=guards[0].name;
  assert.match(guard,/^[a-zA-Z0-9_]+$/);
  db.sqlite.exec(`DROP TRIGGER ${guard}`);
  db.sqlite.prepare('UPDATE sync_state SET revision=0 WHERE uid=?').run(owner);
  const inconsistent=snapshot(db);
  await assert.rejects(finishOnlineConversion(env,claims,query),/commit-unconfirmed/);
  assert.deepEqual(snapshot(db),inconsistent);
}));

void test('activation HTTP routes enforce the current session, strict scope, and Recovery generation',()=>withFixture(async db=>{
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

void test('bounded erasure drains P4 data, activation and save receipts before terminal proof',()=>withFixture(async db=>{
  const paths=['',...Array.from({length:6},(_,i)=>'history_months/2026-0'+(i+1))];
  await activateFixture(db);
  const env=makeEnv(db);
  await commitOnlineSessionBatch(env,claims,input('online-erase-batch01',1,witness,paths));
  const count=table=>db.sqlite.prepare('SELECT count(*) AS n FROM '+table+' WHERE uid=?').get(owner).n;
  assert.equal(count('online_conversion_receipts'),1);
  assert.equal(count('online_sync_receipts'),1);
  const stagedBulk=await bulkFixture(2,'bulk-erasure-test01');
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
    ['online_sync_receipts',1],['online_conversion_receipts',1],
    ['online_bulk_documents',4],['online_bulk_documents',4],
  ]);
  assert.equal(steps.at(-1).outcome,'complete');
  for(const table of ['online_sync_receipts','online_conversion_receipts','online_bulk_documents','cloud_account_keys']) assert.equal(count(table),0);
  assert.equal(db.sqlite.prepare('SELECT '+TERMINAL_HEALTH_ERASURE_PROVEN_SQL+' AS proven FROM sync_subjects s WHERE uid=?').get(owner).proven,1);
  assert.equal(db.sqlite.prepare('SELECT write_protocol FROM sync_state WHERE uid=?').get(owner).write_protocol,4);
}));

void test('save receipts drain in larger steps while ciphertext rows keep the small one',()=>withFixture(async db=>{
  await activateFixture(db);
  const env=makeEnv(db), months=Array.from({length:6},(_,i)=>'history_months/2026-0'+(i+1));
  for(let revision=1;revision<=70;revision++) {
    await commitOnlineSessionBatch(env,claims,
      input('online-many-'+String(revision).padStart(6,'0'),revision,witness,revision===1?months:['']));
  }
  const receipts=()=>db.sqlite.prepare('SELECT count(*) AS n FROM online_sync_receipts WHERE uid=?').get(owner).n;
  db.sqlite.prepare('INSERT INTO health_erasure_jobs (uid,consent_revision,fence_epoch,requested_at_ms) VALUES (?,?,?,?)')
    .run(owner,1,5,Date.now()-1000);
  const expire=()=>db.sqlite.prepare('UPDATE health_erasure_jobs SET lease_until_ms=? WHERE uid=?').run(Date.now()-60000,owner);
  const primary=new D1(db.sqlite), steps=[];
  // The first receipt DELETE loses its lease just before running.
  let lost=false;
  const contended={withSession:mode=>{const actual=primary.withSession(mode);return {prepare(sql){
    const statement=actual.prepare(sql);
    if(lost||!sql.startsWith('DELETE FROM online_sync_receipts')) return statement;
    return {bind:(...args)=>({run(){lost=true;expire();return statement.bind(...args).run();}})};
  }};}};
  for(let i=0;i<12;i++) {
    const before=receipts(), alreadyLost=lost;
    const result=await runOneHealthErasureStep(contended);
    if(lost&&!alreadyLost) assert.equal(receipts(),before);
    if(result.outcome==='awaiting-keys') break;
    if(result.table!=='sync_replicas') steps.push([result.table??result.outcome,result.removed]);
    expire();
  }
  assert.deepEqual(steps,[['sync_documents',4],['sync_documents',3],['contended',undefined],
    ['online_sync_receipts',64],['online_sync_receipts',6],['online_conversion_receipts',1]]);
  assert.equal(receipts(),0);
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

void test('malformed ordinary and bulk writes are refused with 400 before any database write',()=>withFixture(async db=>{
  await activateFixture(db);
  const before=snapshot(db),batch=input(),bulk=await bulkFixture();
  const stage=bulk.stage(true,bulk.documents.slice(0,8));
  const altered=(value,change)=>{const copy=structuredClone(value);change(copy);return copy;};
  const refused=[
    ['online/commit',null],
    ['online/commit',{...batch,unexpected:true}],
    ['online/commit',{...batch,consentRevision:2}],
    ['online/commit',altered(batch,value=>{value.documents.push(structuredClone(value.documents[0]));})],
    ['online/commit',altered(batch,value=>{value.documents[0].document._sync.revision+=1;})],
    ['online/commit',altered(batch,value=>{value.documents[0].document.business={secret:'synthetic'};})],
    ['online/bulk',{...stage,unexpected:true}],
    ['online/bulk',{...bulk.finish,manifest:[...bulk.finish.manifest].reverse()}],
    ['online/bulk',altered(stage,value=>{value.documents[1].path=value.documents[0].path;})],
    ['online/bulk',altered(stage,value=>{value.documents[0].document._sync.revision+=1;})],
    ['online/bulk',altered(stage,value=>{value.documents[0].document._sync.consentRevision=3;})],
    ['online/bulk',altered(stage,value=>{value.documents[0].document._sealed.ciphertext='B'.repeat(950_000);})],
  ];
  for(const [index,[route,body]] of refused.entries()) {
    const reply=await call(db,route,body);
    assert.deepEqual([reply.status,reply.body],[400,{error:'invalid-input'}],'case '+index);
  }
  assert.deepEqual(snapshot(db),before);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM online_bulk_documents').get().n,0);
}));

const monthPath=index=>'history_months/'+String(1000+Math.floor(index/12))+'-'+String(index%12+1).padStart(2,'0');

void test('ordinary saves stop at the 64 MiB account ceiling without partial writes and can still replace documents',()=>withFixture(async db=>{
  await activateFixture(db);
  const large=(revision,from)=>{
    const batch=input('ceiling-batch-'+String(revision).padStart(6,'0'),revision,witness,
      Array.from({length:8},(_,index)=>monthPath(from+index)));
    for(const entry of batch.documents) entry.document._sealed.ciphertext='B'.repeat(900_000);
    return batch;
  };
  for(let revision=1;revision<=9;revision++) {
    assert.equal((await call(db,'online/commit',large(revision,(revision-1)*8))).status,200);
  }
  const before=snapshot(db);
  const refused=await call(db,'online/commit',large(10,72));
  assert.equal(refused.status,413);
  assert.deepEqual(refused.body,{error:'account-capacity'});
  assert.deepEqual(snapshot(db),before);
  // Rewriting the same months replaces their bytes instead of adding them.
  assert.equal((await call(db,'online/commit',large(10,0))).status,200);
  assert.equal(snapshot(db).docs.length,72);
}));

void test('ordinary saves stop at 8192 account documents',()=>withFixture(async db=>{
  await activateFixture(db);
  // Only the synthetic seed bypasses the per-receipt document fence.
  db.sqlite.exec('DROP TRIGGER online_sync_document_insert_fence');
  const seed=db.sqlite.prepare('INSERT INTO sync_documents(uid,path,envelope_json,revision) VALUES (?,?,?,1)');
  const envelope=JSON.stringify(input('ceiling-seed-0001',0).documents[0].document);
  for(let index=0;index<8191;index++) seed.run(owner,monthPath(index),envelope);
  assert.equal((await call(db,'online/commit',input('ceiling-count-0001',1,witness,[monthPath(8191),monthPath(8192)]))).status,413);
  assert.equal((await call(db,'online/commit',input('ceiling-count-0002',1,witness,[monthPath(8191)]))).status,200);
  assert.equal((await call(db,'online/commit',input('ceiling-count-0003',2,witness,[monthPath(8192)]))).status,413);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM sync_documents WHERE uid=?').get(owner).n,8192);
}));
