import { parseOnlineBatch, onlineBatchHash, parseOnlinePage, parseOnlineDocument, parseOnlineReceiptQuery } from './online-session-contract.mjs';
import { activeSessionPredicateSql, activeSessionArgs } from '../auth/session-write-fence.mjs';
import { requireCurrentIndependentSyncFence } from '../recovery/runtime-sync-fence.mjs';

export class OnlineCommitConflict extends Error {
  constructor(code) { super(code); this.name = 'OnlineCommitConflict'; this.code = code; }
}

// The storage core is not itself an HTTP route. Its caller must acquire
// genuine private AuthGate claims (including CSRF/rate proof) and a bounded
// body. A client-supplied witness is only a comparison, never authorization.
function checkClaims(claims, batch) {
  if (claims?.authenticated !== true || claims.emailVerified !== true || claims.csrfVerified !== true
    || claims.rateGatePassed !== true || claims.fenceEpoch !== batch.expectedFenceEpoch
    || claims.healthConsentRevision !== batch.consentRevision) {
    throw new OnlineCommitConflict('access-revoked');
  }
  activeSessionArgs(claims.sessionHash, claims.uid, claims.fenceEpoch);
}

async function observe(env, claims, batch, hash, generation) {
  const row = await env.DB.withSession('first-primary').prepare(`
    SELECT h.revision AS current_revision,t.csrf_hash AS current_witness,
      r.request_hash,r.session_witness,r.expected_revision,r.committed_revision
    FROM sync_state h JOIN sync_subjects s ON s.uid=h.uid
    JOIN auth_sessions t ON t.uid=h.uid AND t.token_hash=?
    JOIN health_consent_acceptances c ON c.uid=s.uid AND c.consent_revision=s.consent_revision
    JOIN sync_writable_cloud_key k ON k.uid=s.uid AND k.consent_revision=s.consent_revision
    LEFT JOIN online_sync_receipts r ON r.uid=h.uid AND r.batch_id=?
      AND r.consent_revision=s.consent_revision AND r.fence_epoch=s.fence_epoch
    WHERE h.uid=? AND h.write_protocol=4 AND s.consent_revision=? AND s.fence_epoch=?
      AND c.privacy_version=? AND c.terms_version=? AND ${activeSessionPredicateSql}
  `).bind(claims.sessionHash,batch.batchId,claims.uid,batch.consentRevision,batch.expectedFenceEpoch,
    env.CONSENT_PRIVACY_VERSION,env.CONSENT_TERMS_VERSION,
    ...activeSessionArgs(claims.sessionHash,claims.uid,claims.fenceEpoch)).first();
  if (!row || !Number.isSafeInteger(row.current_revision) || row.current_revision < batch.expectedRevision) {
    throw new OnlineCommitConflict('online-state-unavailable');
  }
  const sameSession = row.current_witness === batch.sessionWitness;
  if (row.request_hash !== null) {
    if (row.request_hash !== hash || row.session_witness !== batch.sessionWitness
      || row.expected_revision !== batch.expectedRevision
      || row.committed_revision !== batch.expectedRevision + 1
      || row.committed_revision > row.current_revision) {
      throw new OnlineCommitConflict('batch-id-conflict');
    }
    return { outcome: 'committed', batchId: batch.batchId, requestHash: row.request_hash,
      committedRevision: row.committed_revision, currentRevision: row.current_revision, sameSession, recoveryGeneration: generation };
  }
  return { outcome: sameSession && batch.expectedRecoveryGeneration === generation && row.current_revision === batch.expectedRevision
    ? 'retryable' : 'recovery-only', batchId: batch.batchId, requestHash: hash,
    currentRevision: row.current_revision, sameSession, recoveryGeneration: generation };
}

// A new session may inspect an exact historical receipt, but must never
// replay the old ciphertext or use that receipt to replace current state.
export async function inspectOnlineSessionBatch(env, claims, input, expectedGeneration = null) {
  // Receipt-only recovery never transmits the old pending ciphertext.
  const query = parseOnlineReceiptQuery(input);
  checkClaims(claims,query);
  const generation = await requireCurrentIndependentSyncFence(env,claims,expectedGeneration);
  const result = await observe(env,claims,query,query.requestHash,generation);
  await requireCurrentIndependentSyncFence(env,claims,generation);
  return result;
}

export async function commitOnlineSessionBatch(env, claims, input, expectedGeneration = null, beforeWrite = async () => {}) {
  const batch = parseOnlineBatch(input);
  checkClaims(claims,batch);
  const hash = await onlineBatchHash(batch);
  const generation = await requireCurrentIndependentSyncFence(env,claims,expectedGeneration);
  if (batch.expectedRecoveryGeneration !== generation) throw new OnlineCommitConflict('recovery-generation-changed');
  const before = await observe(env,claims,batch,hash,generation);
  if (!before.sameSession) throw new OnlineCommitConflict('session-replaced');
  if (before.outcome === 'committed') {
    await requireCurrentIndependentSyncFence(env,claims,generation);
    return before;
  }
  if (before.outcome !== 'retryable') throw new OnlineCommitConflict('revision-changed');
  const next = batch.expectedRevision + 1;
  // CASE+CHECK aborts rather than silently skipping the first statement.
  // The actual session hash comes from AuthGate; matching the public digest
  // is additional binding to the originating browser session.
  const statements = [
    env.DB.prepare(`INSERT INTO online_sync_receipts
      (uid,batch_id,request_hash,session_witness,expected_revision,committed_revision,
       consent_revision,fence_epoch,document_count)
      VALUES (?,?,CASE WHEN ${activeSessionPredicateSql}
        AND EXISTS (SELECT 1 FROM auth_sessions t WHERE t.token_hash=? AND t.csrf_hash=?)
        AND EXISTS (SELECT 1 FROM health_consent_acceptances c WHERE c.uid=? AND c.consent_revision=?
          AND c.privacy_version=? AND c.terms_version=?)
        THEN ? ELSE '' END,?,?,?,?,?,?)`).bind(
      claims.uid,batch.batchId,...activeSessionArgs(claims.sessionHash,claims.uid,claims.fenceEpoch),
      claims.sessionHash,batch.sessionWitness,claims.uid,batch.consentRevision,
      env.CONSENT_PRIVACY_VERSION,env.CONSENT_TERMS_VERSION,hash,
      batch.sessionWitness,batch.expectedRevision,next,batch.consentRevision,batch.expectedFenceEpoch,batch.documents.length),
    ...batch.documents.map(({ path,document }) => env.DB.prepare(`
      INSERT INTO sync_documents(uid,path,envelope_json,revision) VALUES (?,?,?,?)
      ON CONFLICT(uid,path) DO UPDATE SET envelope_json=excluded.envelope_json,revision=excluded.revision
    `).bind(claims.uid,path,JSON.stringify(document),next)),
    env.DB.prepare('UPDATE sync_state SET revision=? WHERE uid=? AND revision=? AND write_protocol=4')
      .bind(next,claims.uid,batch.expectedRevision),
  ];
  await beforeWrite();
  await requireCurrentIndependentSyncFence(env,claims,generation);
  // A thrown write can have committed. Only the exact receipt readback
  // can distinguish that case; no synthetic ACK and no automatic rebase.
  try { await env.DB.batch(statements); } catch { /* read back below */ }
  await requireCurrentIndependentSyncFence(env,claims,generation);
  const result = await observe(env,claims,batch,hash,generation);
  await requireCurrentIndependentSyncFence(env,claims,generation);
  if (!result.sameSession) throw new OnlineCommitConflict('session-replaced');
  if (result.outcome !== 'committed') {
    throw new OnlineCommitConflict(result.outcome === 'retryable' ? 'commit-unconfirmed' : 'revision-changed');
  }
  return result;
}


// Bounded head+page read with no membership or clock lookup. No page by itself
// authorizes opening the diary: the client must AEAD-open the entire pinned
// snapshot and verify its local state/session before adoption.
export async function readOnlineSessionPage(env, claims, input) {
  const page = parseOnlinePage(input);
  checkClaims(claims,{ expectedFenceEpoch:claims?.fenceEpoch,consentRevision:claims?.healthConsentRevision });
  const generation = await requireCurrentIndependentSyncFence(env,claims,page.expectedRecoveryGeneration);
  const primary = env.DB.withSession('first-primary');
  const sql = page.after === null
    ? 'SELECT path,envelope_json,revision FROM sync_documents WHERE uid=? ORDER BY path LIMIT 9'
    : 'SELECT path,envelope_json,revision FROM sync_documents WHERE uid=? AND path>? ORDER BY path LIMIT 9';
  const [head,list] = await primary.batch([
    primary.prepare(`SELECT h.revision,s.consent_revision,s.fence_epoch
      FROM sync_state h JOIN sync_subjects s ON s.uid=h.uid
      JOIN health_consent_acceptances c ON c.uid=s.uid AND c.consent_revision=s.consent_revision
      JOIN sync_writable_cloud_key k ON k.uid=s.uid AND k.consent_revision=s.consent_revision
      WHERE h.uid=? AND h.write_protocol=4 AND s.consent_revision=? AND s.fence_epoch=?
        AND c.privacy_version=? AND c.terms_version=? AND ${activeSessionPredicateSql}`)
      .bind(claims.uid,claims.healthConsentRevision,claims.fenceEpoch,
        env.CONSENT_PRIVACY_VERSION,env.CONSENT_TERMS_VERSION,
        ...activeSessionArgs(claims.sessionHash,claims.uid,claims.fenceEpoch)),
    primary.prepare(sql).bind(...(page.after === null ? [claims.uid] : [claims.uid,page.after])),
  ]);
  const row = head?.results?.[0];
  if (!row || !Number.isSafeInteger(row.revision) || row.revision < 0
    || !Array.isArray(list?.results) || list.results.length > 9) throw new OnlineCommitConflict('online-state-unavailable');
  if (page.expectedRevision !== null && row.revision !== page.expectedRevision) {
    throw new OnlineCommitConflict('revision-changed');
  }
  const documents = list.results.slice(0,8).map(item=>{
    if (!Number.isSafeInteger(item.revision) || item.revision < 1 || item.revision > row.revision) {
      throw new OnlineCommitConflict('online-state-unavailable');
    }
    return {path:item.path,revision:item.revision,
      document:parseOnlineDocument(JSON.parse(item.envelope_json),item.revision,row.consent_revision)};
  });
  const complete=list.results.length<=8;
  await requireCurrentIndependentSyncFence(env,claims,generation);
  return {uid:claims.uid,revision:row.revision,fenceEpoch:row.fence_epoch,consentRevision:row.consent_revision,recoveryGeneration:generation,
    documents,nextAfter:complete?null:documents.at(-1).path,complete};
}
