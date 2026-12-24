import { acceptedLegalVersionsSql } from '../sql/accepted-legal-versions.mjs';
import { parseOnlineConversionFinish, parseOnlineProtocolQuery } from './online-session-contract.mjs';
import { OnlineCommitConflict } from './online-session-store.mjs';
import { activeSessionPredicateSql, activeSessionArgs } from '../auth/session-write-fence.mjs';
import { requireCurrentIndependentSyncFence } from '../recovery/runtime-sync-fence.mjs';

function scopeArgs(claims, input) {
  if (claims?.authenticated !== true || claims.emailVerified !== true || claims.csrfVerified !== true
    || claims.rateGatePassed !== true || (input.expectedFenceEpoch !== undefined && claims.fenceEpoch !== input.expectedFenceEpoch)
    || (input.consentRevision !== undefined && claims.healthConsentRevision !== input.consentRevision)) {
    throw new OnlineCommitConflict('access-revoked');
  }
  return activeSessionArgs(claims.sessionHash, claims.uid, claims.fenceEpoch);
}

const CURRENT = `FROM sync_state h JOIN sync_subjects s ON s.uid=h.uid
  JOIN health_consent_acceptances c ON c.uid=s.uid AND c.consent_revision=s.consent_revision
  JOIN sync_writable_cloud_key k ON k.uid=s.uid AND k.consent_revision=s.consent_revision
  JOIN auth_sessions t ON t.uid=h.uid AND t.token_hash=?
  WHERE h.uid=? AND s.consent_revision=? AND s.fence_epoch=?
    AND ${acceptedLegalVersionsSql('c')} AND ${activeSessionPredicateSql}`;

function currentArgs(env, claims) {
  return [claims.sessionHash, claims.uid, claims.healthConsentRevision, claims.fenceEpoch,
    env.CONSENT_PRIVACY_VERSION, env.CONSENT_TERMS_VERSION,
    ...activeSessionArgs(claims.sessionHash, claims.uid, claims.fenceEpoch)];
}

async function currentState(env, claims) {
  const row = await env.DB.withSession('first-primary').prepare(
    `SELECT h.write_protocol,h.revision,t.csrf_hash AS witness ${CURRENT}`
  ).bind(...currentArgs(env, claims)).first();
  if (!row || ![3,4].includes(row.write_protocol) || !Number.isSafeInteger(row.revision)
    || row.revision<0 || !/^[a-f0-9]{64}$/.test(row.witness)) {
    throw new OnlineCommitConflict('online-state-unavailable');
  }
  return row;
}

export async function readOnlineProtocolState(env, claims, raw) {
  const input = parseOnlineProtocolQuery(raw);
  scopeArgs(claims, input);
  const generation = await requireCurrentIndependentSyncFence(env, claims, input.expectedRecoveryGeneration);
  const row = await currentState(env, claims);
  await requireCurrentIndependentSyncFence(env, claims, generation);
  return { uid:claims.uid, writeProtocol:row.write_protocol, revision:row.revision,
    fenceEpoch:claims.fenceEpoch, consentRevision:claims.healthConsentRevision, recoveryGeneration:generation };
}

function checkSourceHead(row, input) {
  if (row.witness!==input.sessionWitness) throw new OnlineCommitConflict('session-replaced');
  if (row.write_protocol!==3 || row.revision!==input.expectedRevision) throw new OnlineCommitConflict('revision-changed');
}

async function conversionReceipt(env,claims,input,generation) {
  const row = await env.DB.withSession('first-primary').prepare(`
    SELECT r.conversion_id,r.expected_revision,r.committed_revision,r.session_witness,r.consent_revision,
      r.fence_epoch,r.recovery_generation,r.document_count,h.revision AS current_revision,h.write_protocol
    FROM online_conversion_receipts r JOIN sync_state h ON h.uid=r.uid WHERE r.uid=?
  `).bind(claims.uid).first();
  if (!row) return null;
  if (row.conversion_id!==input.conversionId || row.expected_revision!==input.expectedRevision
    || row.session_witness!==input.sessionWitness || row.consent_revision!==input.consentRevision
    || row.fence_epoch!==input.expectedFenceEpoch || row.recovery_generation!==generation
    || row.document_count!==input.documentCount || row.committed_revision!==input.expectedRevision+1
    || row.write_protocol!==4 || !Number.isSafeInteger(row.current_revision)
    || row.current_revision<row.committed_revision) throw new OnlineCommitConflict('batch-id-conflict');
  return { outcome:'committed',conversionId:row.conversion_id,committedRevision:row.committed_revision,
    currentRevision:row.current_revision,documentCount:row.document_count,recoveryGeneration:generation };
}

/** Activation of a pristine destination is one receipt transaction. SQL
 * independently rejects any prior data or revision, including a late write. */
export async function finishOnlineConversion(env,claims,raw,beforeWrite=async()=>{}) {
  const input=parseOnlineConversionFinish(raw),args=scopeArgs(claims,input);
  const generation=await requireCurrentIndependentSyncFence(env,claims,input.expectedRecoveryGeneration);
  const state=await currentState(env,claims);
  if (state.witness!==input.sessionWitness) throw new OnlineCommitConflict('session-replaced');
  let receipt=await conversionReceipt(env,claims,input,generation);
  if (!receipt) {
    checkSourceHead(state,input);
    await beforeWrite();
    await requireCurrentIndependentSyncFence(env,claims,generation);
    try {
      await env.DB.prepare(`INSERT INTO online_conversion_receipts
        (uid,conversion_id,expected_revision,committed_revision,session_witness,consent_revision,
         fence_epoch,recovery_generation,document_count)
        VALUES (?,CASE WHEN ${activeSessionPredicateSql}
          AND EXISTS (SELECT 1 FROM auth_sessions t WHERE t.token_hash=? AND t.csrf_hash=?)
          AND EXISTS (SELECT 1 FROM health_consent_acceptances c WHERE c.uid=? AND c.consent_revision=?
            AND ${acceptedLegalVersionsSql('c')})
          THEN ? ELSE '' END,?,?,?,?,?,?,?)
      `).bind(claims.uid,...args,claims.sessionHash,input.sessionWitness,claims.uid,input.consentRevision,
        env.CONSENT_PRIVACY_VERSION,env.CONSENT_TERMS_VERSION,input.conversionId,input.expectedRevision,
        input.expectedRevision+1,input.sessionWitness,input.consentRevision,input.expectedFenceEpoch,
        generation,input.documentCount).run();
    } catch { /* A committed switch must survive a lost network response. */ }
    receipt=await conversionReceipt(env,claims,input,generation);
  }
  const after=await currentState(env,claims);
  if (after.witness!==input.sessionWitness) throw new OnlineCommitConflict('session-replaced');
  if (!receipt || after.write_protocol!==4 || after.revision<receipt.currentRevision) {
    throw new OnlineCommitConflict('commit-unconfirmed');
  }
  await requireCurrentIndependentSyncFence(env,claims,generation);
  return receipt;
}
