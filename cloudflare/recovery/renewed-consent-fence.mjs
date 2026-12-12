import { D1_NOW_MS } from '../sql/d1-time.mjs';
import { TERMINAL_HEALTH_ERASURE_PROVEN_SQL } from '../sql/terminal-health-erasure-proof.mjs';
import { IndependentFenceUnavailableError, requireIndependentOwnerFence, armIndependentHealthWithdrawal } from './independent-owner-fence.mjs';

const UID = /^k_[A-Za-z0-9_-]{43}$/;
const HASH = /^[a-f0-9]{64}$/;

// The primary has already advanced its subject. Reconstruct the preceding
// terminal generation from its immutable receipt and recertify every physical
// effect before promoting a missing independent witness. The CAS must still
// equal the terminal value, not an empty archive inferred from missing rows.
const PRIMARY_PROOF = `
  WITH previous AS (
    SELECT f.uid, 'withdrawn' AS status, f.erased_before_revision AS consent_revision,
      f.fence_epoch + 1 AS fence_epoch, f.erased_before_revision
    FROM health_erasure_finalizations f JOIN sync_subjects live ON live.uid = f.uid
    WHERE live.uid = ? AND live.erased_before_revision = f.erased_before_revision
      AND live.consent_revision = f.erased_before_revision + 1
  )
  SELECT live.uid, live.consent_revision, live.fence_epoch, live.erased_before_revision,
    a.privacy_version, a.terms_version, a.accepted_at_ms, a.activation_epoch,
    a.recovery_generation, s.fence_epoch AS prior_fence_epoch
  FROM previous s JOIN sync_subjects live ON live.uid = s.uid
  JOIN health_consent_acceptances a ON a.uid = live.uid AND a.consent_revision = live.consent_revision
  JOIN auth_principals p ON p.uid = live.uid
  WHERE a.over_18_confirmed = 1 AND a.accepted_at_ms > 0 AND a.accepted_at_ms <= ${D1_NOW_MS}
    AND a.activation_epoch = live.fence_epoch AND a.activation_epoch > s.fence_epoch
    AND a.recovery_generation <= ? AND live.consent_revision > 1
    AND live.consent_revision % 2 = 1
    AND ${TERMINAL_HEALTH_ERASURE_PROVEN_SQL}
    AND NOT EXISTS (SELECT 1 FROM cloud_key_issuance i
      WHERE i.uid = live.uid AND i.consent_revision = live.consent_revision)
`;
const ACTIVE = `
    AND live.status = 'active' AND p.status = 'active' AND p.auth_epoch = live.fence_epoch
    AND p.verified_at_ms > 0 AND p.verified_at_ms <= ${D1_NOW_MS}
    AND NOT EXISTS (SELECT 1 FROM health_erasure_jobs j WHERE j.uid = live.uid AND j.status != 'complete')
    AND NOT EXISTS (SELECT 1 FROM kinde_account_erasure_intents i WHERE i.uid = live.uid)
    AND NOT EXISTS (SELECT 1 FROM kinde_account_erasure_requests r WHERE r.uid = live.uid)
`;
const ACCOUNT_BLOCKED = `
    AND live.status = 'withdrawn' AND p.status = 'disabled'
    AND EXISTS (
      SELECT 1 FROM kinde_account_erasure_requests r
      JOIN health_erasure_jobs j ON j.uid = r.uid
      WHERE r.uid = live.uid AND p.auth_epoch = r.prior_auth_epoch + 1
        AND j.consent_revision = live.consent_revision AND j.fence_epoch = live.fence_epoch
        AND j.status IN ('pending', 'processing')
    )
`;

export async function renewedConsentDecisionDigest(row) {
  const value = JSON.stringify(['thelogbook:health-consent-reacceptance:v1',
    row.uid, row.consent_revision, row.fence_epoch, row.erased_before_revision,
    row.prior_fence_epoch, row.privacy_version, row.terms_version,
    row.accepted_at_ms, row.recovery_generation]);
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('');
}

/** Trusted reconciliation only, never a browser endpoint or a session grant.
 * The account-erasure caller must have verified the exact accepted intent
 * before passing its digest. An interrupted positive promotion is retried
 * only from primary evidence; an account denial always wins inside Recovery.
 */
export async function recordVerifiedRenewedConsent(appDb, fenceDb, uid, generation, accountDenialDigest = null, withdrawalClaims = null) {
  try {
    if (!UID.test(uid) || !appDb || !fenceDb || appDb === fenceDb
      || !Number.isSafeInteger(generation) || generation < 1
      || (accountDenialDigest !== null && !HASH.test(accountDenialDigest))) throw Error();
    // A changed global pin cannot revive a positive pending grant. An
    // irreversible account denial may still advance the blocked floor under
    // the current pin, so sealing/reopening cannot strand account erasure.
    const userWithdrawal = withdrawalClaims !== null;
    if (userWithdrawal && (accountDenialDigest !== null || withdrawalClaims.uid !== uid
      || withdrawalClaims.authenticated !== true || withdrawalClaims.csrfVerified !== true
      || withdrawalClaims.rateGatePassed !== true || !HASH.test(withdrawalClaims.sessionHash ?? '')
      || !Number.isSafeInteger(withdrawalClaims.fenceEpoch) || withdrawalClaims.fenceEpoch < 1
      || !Number.isSafeInteger(withdrawalClaims.healthConsentRevision) || withdrawalClaims.healthConsentRevision < 3
      || withdrawalClaims.healthConsentRevision % 2 !== 1)) throw Error();
    const blocked = accountDenialDigest !== null || userWithdrawal;
    const target = blocked ? 'blocked' : 'active';
    const readPrimary = () => appDb.withSession('first-primary').prepare(
      PRIMARY_PROOF + (userWithdrawal ? `
        AND live.status = 'withdrawn' AND p.status = 'active' AND p.auth_epoch = ?
        AND live.consent_revision = ?
        AND EXISTS (SELECT 1 FROM auth_sessions t WHERE t.uid = p.uid AND t.token_hash = ?
          AND t.auth_epoch = p.auth_epoch AND t.revoked_at_ms IS NULL
          AND t.issued_at_ms <= ${D1_NOW_MS} AND t.idle_expires_at_ms > ${D1_NOW_MS}
          AND t.absolute_expires_at_ms > ${D1_NOW_MS})
        AND NOT EXISTS (SELECT 1 FROM health_erasure_jobs j WHERE j.uid = live.uid AND j.status != 'complete')
        AND NOT EXISTS (SELECT 1 FROM kinde_account_erasure_intents i WHERE i.uid = live.uid)
        AND NOT EXISTS (SELECT 1 FROM kinde_account_erasure_requests r WHERE r.uid = live.uid)
      ` : blocked ? ACCOUNT_BLOCKED : ACTIVE)).bind(uid, generation,
        ...(userWithdrawal ? [withdrawalClaims.fenceEpoch, withdrawalClaims.healthConsentRevision, withdrawalClaims.sessionHash] : [])).first();
    const row = await readPrimary();
    if (row?.uid !== uid || !Number.isSafeInteger(row.consent_revision)
      || !Number.isSafeInteger(row.fence_epoch) || !Number.isSafeInteger(row.prior_fence_epoch)
      || row.erased_before_revision !== row.consent_revision - 1
      || row.fence_epoch <= row.prior_fence_epoch
      || !Number.isSafeInteger(row.recovery_generation) || row.recovery_generation < 1
      || (!blocked && row.recovery_generation !== generation)
      || row.recovery_generation > generation
      || !Number.isSafeInteger(row.accepted_at_ms)) throw Error();
    const decision = await renewedConsentDecisionDigest(row);
    const subject = { uid, status: blocked ? 'withdrawn' : 'active', consentRevision: row.consent_revision,
      fenceEpoch: row.fence_epoch, erasedBeforeRevision: row.erased_before_revision };
    try {
      await fenceDb.withSession('first-primary').prepare(`
        INSERT INTO recovery_consent_reacceptances
          (uid, consent_revision, prior_fence_epoch, fence_epoch, recovery_generation, decision_digest, target_status)
        SELECT ?,?,?,?,?,?,?
        WHERE EXISTS (SELECT 1 FROM recovery_control WHERE singleton = 1 AND mode = 'open' AND generation = ?)
          AND ((? IS NULL AND NOT EXISTS (SELECT 1 FROM recovery_account_erasure_denials WHERE uid = ?))
            OR EXISTS (SELECT 1 FROM recovery_account_erasure_denials WHERE uid = ? AND intent_digest = ?))
      `).bind(uid, row.consent_revision, row.prior_fence_epoch, row.fence_epoch, generation,
        decision, target, generation, accountDenialDigest, uid, uid, accountDenialDigest).run();
    } catch { /* A committed witness is recognized only by exact readback. */ }
    const readback = await fenceDb.withSession('first-primary').prepare(`
      SELECT w.decision_digest FROM recovery_consent_reacceptances w
      JOIN recovery_owner_fences f ON f.uid = w.uid AND f.consent_revision = w.consent_revision
        AND f.fence_epoch = w.fence_epoch
      JOIN recovery_control r ON r.singleton = 1 AND r.mode = 'open' AND r.generation = w.recovery_generation
      WHERE w.uid = ? AND w.consent_revision = ? AND w.prior_fence_epoch = ?
        AND w.fence_epoch = ? AND w.recovery_generation = ?
        AND f.erased_before_revision = w.consent_revision - 1
        AND (f.status = ? OR (? = 'blocked' AND f.status = 'withdrawn'))
        AND ((? IS NULL AND NOT EXISTS (SELECT 1 FROM recovery_account_erasure_denials WHERE uid = w.uid))
          OR EXISTS (SELECT 1 FROM recovery_account_erasure_denials WHERE uid = w.uid AND intent_digest = ?))
    `).bind(uid, row.consent_revision, row.prior_fence_epoch, row.fence_epoch, generation,
      target, target, accountDenialDigest, accountDenialDigest).first();
    if (readback?.decision_digest !== decision) throw Error();
    const latest = await readPrimary();
    if (!latest || await renewedConsentDecisionDigest(latest) !== decision) throw Error();
    await requireIndependentOwnerFence(fenceDb, subject, blocked ? 'erasure' : 'fitness', generation);
    return subject;
  } catch { throw new IndependentFenceUnavailableError(); }
}

/** A confirmed revocation wins even if a new primary acceptance has not
 * yet been promoted. Never publish an active floor merely to withdraw it.
 * A concurrent positive promotion can be blocked by the ordinary transition.
 */
export async function armRenewedHealthWithdrawal(appDb, fenceDb, activeSubject, claims, generation) {
  try {
    return await armIndependentHealthWithdrawal(fenceDb, activeSubject, generation);
  } catch {
    try {
      const blocked = await recordVerifiedRenewedConsent(appDb, fenceDb, activeSubject.uid, generation, null, claims);
      if (blocked.consentRevision !== activeSubject.consentRevision || blocked.fenceEpoch !== activeSubject.fenceEpoch
        || blocked.erasedBeforeRevision !== activeSubject.erasedBeforeRevision) throw new IndependentFenceUnavailableError();
      return blocked;
    } catch {
      return await armIndependentHealthWithdrawal(fenceDb, activeSubject, generation);
    }
  }
}
