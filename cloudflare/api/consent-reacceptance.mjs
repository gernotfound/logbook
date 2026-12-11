import { D1_NOW_MS } from '../sql/d1-time.mjs';
import { TERMINAL_HEALTH_ERASURE_PROVEN_SQL } from '../sql/terminal-health-erasure-proof.mjs';
import { requireIndependentOwnerFence } from '../recovery/independent-owner-fence.mjs';
import { requireIndependentAccountAccess } from '../recovery/account-erasure-denials.mjs';

const UID = /^k_[A-Za-z0-9_-]{43}$/;
const HASH = /^[a-f0-9]{64}$/;
const VERSION = /^[A-Za-z0-9._-]{1,32}$/;
const TERMINAL_SESSION = `
  FROM sync_subjects s
  JOIN auth_principals p ON p.uid = s.uid
  JOIN auth_sessions t ON t.uid = p.uid
  WHERE s.uid = ? AND s.status = 'withdrawn'
    AND s.consent_revision = ? AND s.erased_before_revision = s.consent_revision
    AND p.status = 'active' AND p.auth_epoch = ?
    AND p.verified_at_ms > 0 AND p.verified_at_ms <= ${D1_NOW_MS}
    AND t.token_hash = ? AND t.auth_epoch = p.auth_epoch
    AND t.revoked_at_ms IS NULL AND t.issued_at_ms <= ${D1_NOW_MS}
    AND t.idle_expires_at_ms > ${D1_NOW_MS} AND t.absolute_expires_at_ms > ${D1_NOW_MS}
    AND MAX(s.fence_epoch, p.auth_epoch) < 9007199254740991
    AND ${TERMINAL_HEALTH_ERASURE_PROVEN_SQL}
    AND NOT EXISTS (SELECT 1 FROM kinde_account_erasure_intents i WHERE i.uid = s.uid)
    AND NOT EXISTS (SELECT 1 FROM kinde_account_erasure_requests r WHERE r.uid = s.uid)
`;

/**
 * Primary half of a new health-consent generation. Only a trusted AuthGate
 * caller may supply claims. No public route or fitness grant is provided by
 * this boundary: Recovery must independently attest the new generation, and
 * the browser must obtain a fresh verified session and prepare a clean realm.
 * A failed/lost response never licenses use of the previous session.
 */
export async function commitKindeHealthReacceptance(env, claims, body, recoveryGeneration) {
  const fail = () => new Error('consent-reaccept-unavailable');
  if (!env?.DB || !env?.RECOVERY_DB || env.DB === env.RECOVERY_DB
    || typeof env.DB.withSession !== 'function'
    || !claims || claims.authenticated !== true || claims.rateGatePassed !== true
    || claims.emailVerified !== true || claims.csrfVerified !== true
    || !UID.test(claims.uid ?? '') || !HASH.test(claims.sessionHash ?? '')
    || !Number.isSafeInteger(claims.fenceEpoch) || claims.fenceEpoch < 1
    || !Number.isSafeInteger(claims.healthConsentRevision) || claims.healthConsentRevision < 2
    || claims.healthConsentRevision % 2 !== 0 || claims.healthConsentRevision >= Number.MAX_SAFE_INTEGER
    || !Number.isSafeInteger(recoveryGeneration) || recoveryGeneration < 1
    || !VERSION.test(env.CONSENT_PRIVACY_VERSION ?? '') || !VERSION.test(env.CONSENT_TERMS_VERSION ?? '')
    || !body || Object.keys(body).sort().join(',') !== 'acceptance,action,expectedRevision'
    || body.action !== 'accept-new' || body.expectedRevision !== claims.healthConsentRevision
    || !body.acceptance
    || Object.keys(body.acceptance).sort().join(',') !== 'acceptedHealthData,acceptedTerms,confirmsOver18,privacyVersion,termsVersion'
    || body.acceptance.acceptedHealthData !== true || body.acceptance.acceptedTerms !== true
    || body.acceptance.confirmsOver18 !== true
    || body.acceptance.privacyVersion !== env.CONSENT_PRIVACY_VERSION
    || body.acceptance.termsVersion !== env.CONSENT_TERMS_VERSION) throw fail();
  try {
    const { DB: db, RECOVERY_DB: recovery } = env;
    const args = [claims.uid, body.expectedRevision, claims.fenceEpoch, claims.sessionHash];
    const row = await db.withSession('first-primary').prepare(`
      SELECT s.uid, s.fence_epoch, MAX(s.fence_epoch, p.auth_epoch) + 1 AS next_epoch
      ${TERMINAL_SESSION}
    `).bind(...args).first();
    if (row?.uid !== claims.uid || !Number.isSafeInteger(row.fence_epoch)
      || !Number.isSafeInteger(row.next_epoch) || row.next_epoch <= row.fence_epoch
      || row.next_epoch <= claims.fenceEpoch) throw fail();
    const terminal = { uid: claims.uid, status: 'withdrawn', consentRevision: body.expectedRevision,
      fenceEpoch: row.fence_epoch, erasedBeforeRevision: body.expectedRevision };
    await requireIndependentOwnerFence(recovery, terminal, 'terminal', recoveryGeneration);
    await requireIndependentAccountAccess(recovery, claims.uid, recoveryGeneration);
    try {
      await db.withSession('first-primary').prepare(`
        INSERT INTO health_consent_acceptances
          (uid, consent_revision, privacy_version, terms_version, accepted_at_ms,
           over_18_confirmed, activation_epoch, recovery_generation)
        SELECT s.uid, s.consent_revision + 1, ?, ?, ${D1_NOW_MS}, 1,
          MAX(s.fence_epoch, p.auth_epoch) + 1, ?
        ${TERMINAL_SESSION}
          AND s.fence_epoch = ? AND MAX(s.fence_epoch, p.auth_epoch) + 1 = ?
      `).bind(env.CONSENT_PRIVACY_VERSION, env.CONSENT_TERMS_VERSION, recoveryGeneration,
        ...args, row.fence_epoch, row.next_epoch).run();
    } catch { /* Lost response: only exact primary readback can attest the rotation. */ }

    const readback = await db.withSession('first-primary').prepare(`
      SELECT a.uid FROM health_consent_acceptances a
      JOIN sync_subjects s ON s.uid = a.uid AND s.consent_revision = a.consent_revision
      JOIN auth_principals p ON p.uid = a.uid
      WHERE a.uid = ? AND a.consent_revision = ? AND a.activation_epoch = ?
        AND a.recovery_generation = ? AND a.privacy_version = ? AND a.terms_version = ?
        AND a.over_18_confirmed = 1 AND a.accepted_at_ms <= ${D1_NOW_MS}
        AND s.status = 'active' AND s.fence_epoch = a.activation_epoch
        AND s.erased_before_revision = a.consent_revision - 1
        AND p.status = 'active' AND p.auth_epoch = s.fence_epoch
        AND NOT EXISTS (SELECT 1 FROM kinde_account_erasure_intents i WHERE i.uid = a.uid)
        AND NOT EXISTS (SELECT 1 FROM kinde_account_erasure_requests r WHERE r.uid = a.uid)
    `).bind(claims.uid, body.expectedRevision + 1, row.next_epoch, recoveryGeneration,
      env.CONSENT_PRIVACY_VERSION, env.CONSENT_TERMS_VERSION).first();
    if (readback?.uid !== claims.uid) throw fail();
    await requireIndependentOwnerFence(recovery, terminal, 'terminal', recoveryGeneration);
    await requireIndependentAccountAccess(recovery, claims.uid, recoveryGeneration);
    return { kind: 'reauthentication-required' };
  } catch { throw fail(); }
}
