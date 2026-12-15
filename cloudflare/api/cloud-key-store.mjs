import {
  CloudKeyUnavailableError, wrapCloudAccountDataKey, unwrapCloudAccountDataKey,
} from './cloud-key-crypto.mjs';

import { D1_NOW_MS } from '../sql/d1-time.mjs';
import { requireCurrentIndependentSyncFence } from '../recovery/runtime-sync-fence.mjs';
import { requireIndependentOwnerFence, readOpenRecoveryGeneration } from '../recovery/independent-owner-fence.mjs';

const HASH = /^[a-f0-9]{64}$/;
const LEGAL = /^[A-Za-z0-9._-]{1,32}$/;
const NOW = D1_NOW_MS;
const activePurpose = purpose => purpose === 'sync' || purpose === 'recovery-inspect';

// Read the live session and consent at the same D1 primary that stores the
// wrapped ADK. The private AuthGate is necessary but not sufficient: a logout
// or withdrawal may have committed since it returned its trusted claims.
const IDENTITY_SQL = `
  FROM auth_sessions t
  JOIN auth_principals p ON p.uid = t.uid
  JOIN sync_subjects s ON s.uid = p.uid
  JOIN health_consent_acceptances c ON c.uid = s.uid
  LEFT JOIN cloud_account_keys k ON k.uid = s.uid
  LEFT JOIN cloud_key_issuance i ON i.uid = k.uid AND i.consent_revision = k.consent_revision
  WHERE p.uid = ? AND p.status = 'active' AND p.auth_epoch = ?
    AND t.token_hash = ? AND t.uid = p.uid AND t.auth_epoch = p.auth_epoch
    AND t.revoked_at_ms IS NULL
    AND t.issued_at_ms <= ${NOW}
    AND t.idle_expires_at_ms > ${NOW}
    AND t.absolute_expires_at_ms > ${NOW}
    AND c.over_18_confirmed = 1 AND c.accepted_at_ms > 0
    AND c.accepted_at_ms <= ${NOW}
    AND c.consent_revision = s.consent_revision
    AND s.consent_revision = ?
`;
const ACTIVE_SQL = `
  AND p.verified_at_ms IS NOT NULL
  AND p.verified_at_ms > 0 AND p.verified_at_ms <= ${NOW}
  AND s.status = 'active' AND s.fence_epoch = p.auth_epoch
  AND s.consent_revision >= 1 AND s.consent_revision % 2 = 1
    AND s.erased_before_revision = s.consent_revision - 1
  AND c.privacy_version = ? AND c.terms_version = ?
  AND NOT EXISTS (SELECT 1 FROM health_erasure_jobs j
    WHERE j.uid = s.uid AND j.status != 'complete')
`;
const RIGHTS_SQL = `
  -- Rights-only depends on the live session and original acceptance, not
  -- current email verification. It cannot issue keys or enable fitness sync.
  AND s.status = 'withdrawn' AND s.fence_epoch <= p.auth_epoch
  AND s.consent_revision >= 1 AND s.consent_revision % 2 = 1
    AND s.erased_before_revision = s.consent_revision - 1
  AND EXISTS (SELECT 1 FROM health_erasure_jobs j
    WHERE j.uid = s.uid AND j.consent_revision = s.consent_revision
      AND j.fence_epoch = s.fence_epoch
      AND j.status IN ('pending', 'processing'))
`;

function trustedClaims(claims, env, purpose) {
  if (!claims || typeof claims !== 'object' || Array.isArray(claims)
    || claims.authenticated !== true || typeof claims.emailVerified !== 'boolean'
    || (activePurpose(purpose) && !claims.emailVerified)
    || claims.rateGatePassed !== true || claims.csrfVerified !== true
    || typeof claims.uid !== 'string' || !claims.uid
    || claims.uid.length > 128 || claims.uid.trim() !== claims.uid
    || claims.uid.includes('/') || !HASH.test(claims.sessionHash ?? '')
    || !Number.isSafeInteger(claims.healthConsentRevision)
    || claims.healthConsentRevision < 1
    || !Number.isSafeInteger(claims.fenceEpoch) || claims.fenceEpoch < 1
    || (!activePurpose(purpose) && purpose !== 'rights-export')
    || !env || typeof env.CLOUD_ACCOUNT_KEK_V1 !== 'string'
    || (activePurpose(purpose) && (
      !LEGAL.test(env.CONSENT_PRIVACY_VERSION ?? '')
      || !LEGAL.test(env.CONSENT_TERMS_VERSION ?? '')
    ))) throw new CloudKeyUnavailableError();
  return [claims.uid, claims.fenceEpoch, claims.sessionHash, claims.healthConsentRevision,
    ...(activePurpose(purpose) ? [env.CONSENT_PRIVACY_VERSION, env.CONSENT_TERMS_VERSION] : [])];
}
const KEY_COLUMNS = `SELECT k.uid AS key_uid, k.consent_revision AS key_consent_revision,
  k.format, k.version, k.key_version, k.iv, k.ciphertext, k.tag, k.issued_at_ms,
  i.issued_at_ms AS issuance_at_ms`;
function keyEnvelope(row, uid, revision) {
  if (!row?.key_uid) return null;
  if (row.key_uid !== uid || row.key_consent_revision !== revision
    || !Number.isSafeInteger(row.issued_at_ms) || row.issued_at_ms < 1
    || row.issuance_at_ms !== row.issued_at_ms) {
    throw new CloudKeyUnavailableError();
  }
  return {
    uid, format: row.format, version: row.version, keyVersion: row.key_version,
    iv: row.iv, ciphertext: row.ciphertext, tag: row.tag,
  };
}
function sameKey(left, right) {
  return !!left && !!right && Object.keys(left).every(key => left[key] === right[key]);
}
async function readAuthorized(primary, args, purpose, recoveryDb, expectedRecoveryGeneration) {
  if (!primary || typeof primary.prepare !== 'function') throw new CloudKeyUnavailableError();
  const sql = activePurpose(purpose) ? KEY_COLUMNS + IDENTITY_SQL + ACTIVE_SQL
    : KEY_COLUMNS + ', s.uid, s.status, s.consent_revision, s.fence_epoch, s.erased_before_revision'
      + IDENTITY_SQL + RIGHTS_SQL;
  const row = await primary.prepare(sql).bind(...args).first();
  if (!row) throw new CloudKeyUnavailableError();
  const wrapped = keyEnvelope(row, args[0], args[3]);
  let recoveryGeneration = expectedRecoveryGeneration;
  if (wrapped && purpose === 'rights-export') {
    // The healthcare subject epoch may predate a renewed Auth session.
    // Compare the independently recorded withdrawal to the SQL subject,
    // not to the Auth epoch echoed in the response.
    recoveryGeneration = await requireIndependentOwnerFence(recoveryDb, {
      uid: row.uid, status: row.status, consentRevision: row.consent_revision,
      fenceEpoch: row.fence_epoch, erasedBeforeRevision: row.erased_before_revision,
    }, 'rights', expectedRecoveryGeneration);
  }
  return { wrapped, recoveryGeneration };
}

// No caller-supplied ADK, username or journal bytes are accepted. Every
// provision is a single conditional SQLite write; its trigger creates the
// permanent per-consent issuance marker in the SAME transaction. The readback
// is mandatory after an ambiguous response or a racing provisioner.
const provisionSql = renewed => `
  INSERT INTO cloud_account_keys(
    uid, consent_revision, format, version, key_version,
    iv, ciphertext, tag, issued_at_ms
  )
  SELECT s.uid, s.consent_revision, ?, 1, 1, ?, ?, ?, ${NOW}
  FROM sync_subjects s
  JOIN sync_state state ON state.uid = s.uid
  JOIN auth_principals p ON p.uid = s.uid
  JOIN auth_sessions t ON t.uid = p.uid
  JOIN health_consent_acceptances c ON c.uid = s.uid
  WHERE s.uid = ? AND s.status = 'active'
    AND s.consent_revision = ? AND s.fence_epoch = ?
    AND ${renewed ? `EXISTS (SELECT 1 FROM sync_renewed_generation_start start
      WHERE start.uid = s.uid AND start.consent_revision = s.consent_revision)`
      : 's.consent_revision = 1 AND s.erased_before_revision = 0 AND state.revision = 0'}
    AND p.status = 'active' AND p.auth_epoch = s.fence_epoch
    AND p.verified_at_ms > 0 AND p.verified_at_ms <= ${NOW}
    AND t.token_hash = ? AND t.auth_epoch = p.auth_epoch
    AND t.revoked_at_ms IS NULL AND t.issued_at_ms <= ${NOW}
    AND t.idle_expires_at_ms > ${NOW}
    AND t.absolute_expires_at_ms > ${NOW}
    AND c.consent_revision = s.consent_revision AND c.over_18_confirmed = 1
    AND c.accepted_at_ms > 0 AND c.accepted_at_ms <= ${NOW}
    AND c.privacy_version = ? AND c.terms_version = ?
    AND NOT EXISTS (SELECT 1 FROM health_erasure_jobs j
      WHERE j.uid = s.uid AND j.status != 'complete')
    AND NOT EXISTS (SELECT 1 FROM sync_documents d WHERE d.uid = s.uid)
    AND NOT EXISTS (SELECT 1 FROM sync_replicas r WHERE r.uid = s.uid)
    AND NOT EXISTS (SELECT 1 FROM sync_receipts r WHERE r.uid = s.uid)
    AND NOT EXISTS (SELECT 1 FROM sync_replica_mutations m WHERE m.uid = s.uid)
    AND NOT EXISTS (SELECT 1 FROM online_sync_receipts WHERE uid = s.uid)
    AND NOT EXISTS (SELECT 1 FROM online_conversion_documents WHERE uid = s.uid)
    AND NOT EXISTS (SELECT 1 FROM online_conversion_receipts WHERE uid = s.uid)
    AND NOT EXISTS (SELECT 1 FROM online_bulk_documents WHERE uid = s.uid)
    AND NOT EXISTS (SELECT 1 FROM cloud_key_issuance i
      WHERE i.uid = s.uid AND i.consent_revision = s.consent_revision)
  ON CONFLICT(uid) DO NOTHING
  RETURNING uid
`;

/**
 * Candidate trusted-server boundary, NOT a public HTTP endpoint.
 * "recovery-inspect" reads only an existing ADK under active fitness fences;
 * unlike "sync", it must never write the issuance ledger. "rights-export"
 * never provisions a missing ADK; a revoked consent can
 * authorize an existing key only with primary erasure-job proof and a
 * matching independent withdrawal. Recheck after asynchronous AES-GCM open.
 */
export async function releaseCloudAccountDataKey(db, env, claims, purpose = 'sync', expectedRecoveryGeneration = null) {
  let candidate;
  try {
    const args = trustedClaims(claims, env, purpose);
    if (!db || typeof db.withSession !== 'function') throw new CloudKeyUnavailableError();
    const recovery = env.RECOVERY_DB;
    if (purpose === 'rights-export' && (!recovery || recovery === db || recovery === env.DB)) {
      throw new CloudKeyUnavailableError();
    }
    const primary = db.withSession('first-primary');

    // The later-generation store boundary itself must verify the independent
    // witness. A trusted caller cannot provision from a primary-only consent.
    const renewed = activePurpose(purpose) && claims.healthConsentRevision > 1;
    const verifyRenewed = generation => requireCurrentIndependentSyncFence(
      {...env, DB: db}, claims, generation);
    if (renewed) expectedRecoveryGeneration = await verifyRenewed(expectedRecoveryGeneration);
    let { wrapped, recoveryGeneration } = await readAuthorized(primary, args, purpose, recovery, expectedRecoveryGeneration);
    if (!wrapped && purpose === 'sync') {
      candidate = crypto.getRandomValues(new Uint8Array(32));
      const envelope = await wrapCloudAccountDataKey(claims.uid, candidate, env.CLOUD_ACCOUNT_KEK_V1, claims.healthConsentRevision);
      candidate.fill(0);
      candidate = undefined;

      // Recheck the HTTP caller's independent proof after asynchronous crypto.
      if (renewed) await verifyRenewed(recoveryGeneration);
      else if (recoveryGeneration !== null) await readOpenRecoveryGeneration(recovery, recoveryGeneration);

      // A lost/ambiguous D1 reply cannot establish a new key. Re-read from
      // the primary and unwrap ONLY the stored winner, never the candidate.
      try {
        await primary.prepare(provisionSql(renewed)).bind(
          envelope.format, envelope.iv, envelope.ciphertext, envelope.tag,
          claims.uid, claims.healthConsentRevision, claims.fenceEpoch,
          claims.sessionHash, env.CONSENT_PRIVACY_VERSION, env.CONSENT_TERMS_VERSION,
        ).first();
      } catch {
        // The primary readback below may reconcile a committed insert.
      }
      ({ wrapped, recoveryGeneration } = await readAuthorized(primary, args, purpose, recovery, recoveryGeneration));
    }
    if (!wrapped) throw new CloudKeyUnavailableError();

    const adk = await unwrapCloudAccountDataKey(claims.uid, wrapped, env.CLOUD_ACCOUNT_KEK_V1, claims.healthConsentRevision);
    try {
      const latest = await readAuthorized(db.withSession('first-primary'), args, purpose, recovery, recoveryGeneration);
      if (!sameKey(wrapped, latest.wrapped)) throw new CloudKeyUnavailableError();
      if (renewed) await verifyRenewed(recoveryGeneration);
      return adk;
    } catch {
      adk.fill(0);
      throw new CloudKeyUnavailableError();
    }
  } catch {
    throw new CloudKeyUnavailableError();
  } finally {
    candidate?.fill(0);
  }
}
