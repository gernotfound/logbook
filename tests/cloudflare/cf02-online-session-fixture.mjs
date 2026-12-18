import assert from 'node:assert/strict';
import { makeEnv, owner, syntheticSessionHash } from './cf02-documents-fixture.mjs';
import { onlineBatchHash } from '../../cloudflare/api/online-session-contract.mjs';
import { finishOnlineConversion } from '../../cloudflare/api/online-conversion-store.mjs';

export const witness = 'c'.repeat(64);
export const claims = { uid: owner, authenticated: true, emailVerified: true, csrfVerified: true,
  rateGatePassed: true, sessionHash: syntheticSessionHash, fenceEpoch: 5, healthConsentRevision: 1 };

export function input(id='online-batch-0001', revision=1, sessionWitness=witness, paths=['']) {
  return { batchId:id, expectedRevision:revision, expectedFenceEpoch:5, consentRevision:1, sessionWitness, expectedRecoveryGeneration:2,
    documents:paths.map(path=>({path,document:{_schemaVersion:1,
      _sync:{protocolVersion:4,revision:revision+1,consentRevision:1},
      _sealed:{format:'thelogbook-cloud-document',version:2,nonce:'A'.repeat(32),ciphertext:'B'.repeat(48)}
    }})) };
}

export async function receiptQuery(batch) {
  const { documents: _documents, ...scope }=batch;
  return { ...scope,requestHash:await onlineBatchHash(batch) };
}

export function conversionScope(revision=0, id='conversion-empty-0001', sessionWitness=witness) {
  return { conversionId:id, expectedRevision:revision, sessionWitness, expectedFenceEpoch:5, consentRevision:1, expectedRecoveryGeneration:2 };
}

export async function activateFixture(db) {
  const result=await finishOnlineConversion(makeEnv(db),claims,{...conversionScope(),documentCount:0});
  assert.equal(result.committedRevision,1);
}

export function snapshot(db) {
  return {
    revision:db.sqlite.prepare('SELECT revision FROM sync_state WHERE uid=?').get(owner).revision,
    docs:db.sqlite.prepare('SELECT * FROM sync_documents ORDER BY path').all(),
    receipts:db.sqlite.prepare('SELECT * FROM online_sync_receipts ORDER BY batch_id').all(),
    replicas:db.sqlite.prepare('SELECT * FROM sync_replicas ORDER BY slot').all(),
  };
}

export function replaceSession(db) {
  const sessionHash='d'.repeat(64), newWitness='e'.repeat(64), now=Date.now()-1;
  db.sqlite.prepare(`INSERT INTO auth_sessions
    (token_hash,uid,auth_epoch,csrf_hash,issued_at_ms,idle_expires_at_ms,absolute_expires_at_ms)
    VALUES (?,?,?,?,?,?,?)`).run(sessionHash,owner,5,newWitness,now,now+86400000,now+2592000000);
  return { sessionHash,newWitness,claims:{...claims,sessionHash} };
}
