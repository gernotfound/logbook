import { IndependentFenceUnavailableError, readOpenRecoveryGeneration, requireIndependentOwnerFence } from './independent-owner-fence.mjs';

import { recordVerifiedRenewedConsent } from './renewed-consent-fence.mjs';

import { INTENT_SCOPE, generationBoundReceiptHash, intentScopeArgs, validErasureIntent } from '../jobs/kinde-erasure-intent.mjs';

const UID = /^k_[A-Za-z0-9_-]{43}$/;

const INTENT_CONTEXT = 'thelogbook:kinde-erasure-intent:v1';

/**
 * The candidate Auth boundary must check this even when the application's
 * restored database still presents an active principal or session.
 * @param {{ withSession: (policy: 'first-primary') => any }} recoveryDb
 * @param {string} uid
 * @param {number | null} [expectedGeneration]
 */
export async function requireIndependentAccountAccess(recoveryDb, uid, expectedGeneration = null) {
  if (!UID.test(uid)) throw new IndependentFenceUnavailableError();
  try {
    // One primary SQLite snapshot must prove both the open generation and
    // absence of an irreversible account denial. Separate reads can straddle
    // an erasure without noticing the unchanged Recovery generation.
    const row = await recoveryDb.withSession('first-primary').prepare(`
      SELECT mode, generation, EXISTS (
        SELECT 1 FROM recovery_account_erasure_denials WHERE uid = ?
      ) AS denied FROM recovery_control WHERE singleton = 1
    `).bind(uid).first();
    if (row?.mode === 'open' && row.denied === 0
      && Number.isSafeInteger(row.generation) && row.generation >= 1
      && (expectedGeneration === null || row.generation === expectedGeneration)) {
      return row.generation;
    }
  } catch {
    // Sealed, unknown or unavailable registry must stop access.
  }
  throw new IndependentFenceUnavailableError();
}

/**
 * Candidate-only identity/session Recovery guard, shared by Kinde callback,
 * session readback and AuthGate. Absent opt-in preserves the existing
 * identity-only Production flow; any explicit invalid value fails closed.
 * The external generation pin must be provisioned independently of the D1
 * subject to rollback. This is not a distributed transaction: all private
 * routes must enforce the same guard before functional activation.
 *
 * @param {any} env
 */
function pinnedIdentityRecovery(env) {
  if (env?.CF08_IDENTITY_RECOVERY_FENCE === undefined) return null;
  if (env.CF08_IDENTITY_RECOVERY_FENCE !== 'enabled'
    || !env.DB || !env.RECOVERY_DB || env.DB === env.RECOVERY_DB
    || typeof env.RECOVERY_DB.withSession !== 'function') {
    throw new IndependentFenceUnavailableError();
  }
  const pin = env.CF06_RECOVERY_GENERATION;
  if (typeof pin !== 'string' || !/^[1-9][0-9]{0,14}$/.test(pin)
    || !Number.isSafeInteger(Number(pin)) || String(Number(pin)) !== pin) {
    throw new IndependentFenceUnavailableError();
  }
  return { db: env.RECOVERY_DB, generation: Number(pin) };
}

/** Before OAuth state writes or consumption, reject a sealed or stale Recovery
 * deployment; return the pinned generation for the state digest. The subject is not
 * authenticated yet, so the owner-denial check still belongs to callback. */
export async function requirePinnedIdentityRecoveryReady(env) {
  const pinned = pinnedIdentityRecovery(env);
  return pinned ? await readOpenRecoveryGeneration(pinned.db, pinned.generation) : null;
}

/** @param {any} env
 * @param {string} uid
 */
export async function requirePinnedIdentityRecoveryAccess(env, uid) {
  const pinned = pinnedIdentityRecovery(env);
  if (!pinned) return null;
  const generation = await requireIndependentAccountAccess(pinned.db, uid, pinned.generation);
  // A denial inserted between primary reads must be observed before this
  // request can emit cookies or AuthGate claims.
  return await requireIndependentAccountAccess(pinned.db, uid, generation);
}

/** @param {import('../jobs/kinde-erasure-intent.mjs').ErasureIntent} intent */
async function digestForIntent(intent) {
  const { uid, authEpoch, receiptHash, authenticatedAtMs, confirmedAtMs } = intent;
  if (!validErasureIntent(intent)) throw new IndependentFenceUnavailableError();
  const fields = intent.operatorOrderHash !== undefined
    ? ['thelogbook:kinde-operator-intent:v1', uid, authEpoch, receiptHash, confirmedAtMs, intent.operatorOrderHash]
    : intent.inactivity
    ? ['thelogbook:kinde-inactivity-intent:v1', uid, authEpoch, receiptHash, confirmedAtMs,
      intent.inactivity.generation, intent.inactivity.lastRecordedAtMs, intent.inactivity.eligibleAtMs]
    : [INTENT_CONTEXT, uid, authEpoch, receiptHash, authenticatedAtMs, confirmedAtMs];
  const bytes = new TextEncoder().encode(JSON.stringify(fields));
  const hashed = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hashed), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** @param {any} recoveryDb @param {string} uid @param {string} digest @param {number | null} expected */
async function verifyStoredDenial(recoveryDb, uid, digest, expected = null) {
  try {
    const stored = await recoveryDb.withSession('first-primary').prepare(`
      SELECT d.uid, d.intent_digest, r.generation FROM recovery_account_erasure_denials d
      CROSS JOIN recovery_control r
      WHERE d.uid = ? AND r.singleton = 1 AND r.mode = 'open'
    `).bind(uid).first();
    if (stored?.uid === uid && stored.intent_digest === digest
      && Number.isSafeInteger(stored.generation) && stored.generation >= 1
      && (expected === null || stored.generation === expected)) return stored.generation;
  } catch {
    // A primary read failure cannot prove a denial.
  }
  throw new IndependentFenceUnavailableError();
}

/**
 * Record an already verified, durable application intent. In production
 * the caller must pass the two primary D1 bindings with independent IAM.
 * @param {{ withSession: (policy: 'first-primary') => any }} recoveryDb
 * @param {Parameters<typeof digestForIntent>[0]} intent
 * @param {number | null} [expected]
 */
export async function armIndependentAccountErasureDenial(recoveryDb, intent, expected = null) {
  const generation = await readOpenRecoveryGeneration(recoveryDb, expected);
  const { uid } = intent;
  const digest = await digestForIntent(intent);
  // A restored automatic or operator intent cannot establish a new denial under a
  // different registry generation. A denial already committed independently
  // is irreversible and can still be reconciled using its exact digest.
  const boundReceipt = await generationBoundReceiptHash(intent, generation);
  if (boundReceipt !== null && intent.receiptHash !== boundReceipt) {
    await verifyStoredDenial(recoveryDb, uid, digest, generation);
    return true;
  }
  try {
    await recoveryDb.withSession('first-primary').prepare(`
      INSERT INTO recovery_account_erasure_denials (uid, intent_digest)
      SELECT ?, ? WHERE EXISTS (SELECT 1 FROM recovery_control WHERE singleton = 1 AND mode = 'open' AND generation = ?)
        AND NOT EXISTS (SELECT 1 FROM recovery_account_erasure_denials WHERE uid = ?)
    `).bind(uid, digest, generation, uid).run();
  } catch {
    // A lost write response does not distinguish commit from failure.
  }
  await verifyStoredDenial(recoveryDb, uid, digest, generation);
  return true;
}

/**
 * Read-only proof for a runner that is already processing the accepted job.
 * @param {Parameters<typeof armIndependentAccountErasureDenial>[0]} recoveryDb
 * @param {Parameters<typeof digestForIntent>[0]} intent
 * @param {number | null} [expected]
 */
export async function readIndependentAccountErasureGeneration(recoveryDb, intent, expected = null) {
  return verifyStoredDenial(recoveryDb, intent.uid, await digestForIntent(intent), expected);
}

/** @param {Parameters<typeof readIndependentAccountErasureGeneration>[0]} recoveryDb
 * @param {Parameters<typeof readIndependentAccountErasureGeneration>[1]} intent
 * @param {number | null} [expected]
 */
export async function requireIndependentAccountErasureDenial(recoveryDb, intent, expected = null) {
  await readIndependentAccountErasureGeneration(recoveryDb, intent, expected);
  return true;
}

/**
 * A first consent can commit in the application D1 before its independent
 * pending floor is promoted. Account denial already blocks access, but the
 * health runner also needs the exact withdrawn generation. Never promote to
 * active to repair this gap. The accepted account request, original consent
 * and queued health job are the authority for this one-way transition.
 * @param {{ withSession: (policy: 'first-primary') => any }} appDb
 * @param {Parameters<typeof armIndependentAccountErasureDenial>[0]} recoveryDb
 * @param {Parameters<typeof digestForIntent>[0]} intent
 * @param {number | null} [expected]
 */
export async function reconcileAccountErasureHealthFence(appDb, recoveryDb, intent, expected = null) {
  if (!appDb || !recoveryDb || appDb === recoveryDb) throw new IndependentFenceUnavailableError();
  const { uid } = intent;
  const digest = await digestForIntent(intent);
  try {
    const generation = await verifyStoredDenial(recoveryDb, uid, digest, expected);
    const subject = await appDb.withSession('first-primary').prepare(`
      SELECT s.uid, s.fence_epoch, s.consent_revision, s.erased_before_revision
      FROM kinde_account_erasure_requests r
      JOIN kinde_account_erasure_intents i ON i.uid = r.uid
      JOIN auth_principals p ON p.uid = r.uid
      JOIN sync_subjects s ON s.uid = r.uid
      JOIN health_consent_acceptances c ON c.uid = s.uid
      JOIN health_erasure_jobs j ON j.uid = s.uid AND j.consent_revision = s.consent_revision
      WHERE ${INTENT_SCOPE}
        AND p.status = 'disabled' AND p.auth_epoch = r.prior_auth_epoch + 1
        AND s.status = 'withdrawn' AND s.consent_revision % 2 = 1
        AND s.erased_before_revision = CASE WHEN s.consent_revision = 1 THEN 0 ELSE s.consent_revision - 1 END
        AND c.consent_revision = s.consent_revision AND c.over_18_confirmed = 1
        AND j.fence_epoch = s.fence_epoch AND j.status IN ('pending', 'processing')
    `).bind(...intentScopeArgs(intent)).first();
    if (subject?.uid !== uid || !Number.isSafeInteger(subject.fence_epoch) || subject.fence_epoch < 1) {
      throw new IndependentFenceUnavailableError();
    }
    if (subject.consent_revision > 1) {
      const withdrawn = { uid, status: 'withdrawn', consentRevision: subject.consent_revision,
        fenceEpoch: subject.fence_epoch, erasedBeforeRevision: subject.erased_before_revision };
      try {
        await requireIndependentOwnerFence(recoveryDb, withdrawn, 'erasure', generation);
      } catch {
        // New consent may have committed only in the application D1. The
        // accepted account decision must recover a blocked, never active, floor.
        await recordVerifiedRenewedConsent(appDb, recoveryDb, uid, generation, digest);
      }
      await verifyStoredDenial(recoveryDb, uid, digest, generation);
      return;
    }
    try {
      await recoveryDb.withSession('first-primary').prepare(`
        UPDATE recovery_owner_fences SET status = 'blocked', consent_revision = 1,
          change_seq = change_seq + 1
        WHERE uid = ? AND status = 'pending' AND consent_revision = 0
          AND fence_epoch = ? AND erased_before_revision = 0
          AND EXISTS (SELECT 1 FROM recovery_account_erasure_denials WHERE uid = ? AND intent_digest = ?)
          AND EXISTS (SELECT 1 FROM recovery_control WHERE singleton = 1 AND mode = 'open' AND generation = ?)
      `).bind(uid, subject.fence_epoch, uid, digest, generation).run();
    } catch {
      // A lost reply may have committed the monotone denial transition.
    }
    await requireIndependentOwnerFence(recoveryDb, {
      uid, status: 'withdrawn', consentRevision: 1, fenceEpoch: subject.fence_epoch,
      erasedBeforeRevision: 0,
    }, 'erasure');
    await verifyStoredDenial(recoveryDb, uid, digest, generation);
  } catch {
    throw new IndependentFenceUnavailableError();
  }
}
